//! Direct windows-rs 0.61.3 implementation; no dispatcher/message-loop thread.
//! All resource owners live on the calling blocking worker. The WGC callback only
//! signals a bounded channel; it never owns a session, frame pool, or GPU device.
use crate::{
    policy::{self, Budget},
    *,
};
use std::{
    mem::size_of,
    sync::{atomic::Ordering, mpsc, Mutex},
    time::{SystemTime, UNIX_EPOCH},
};
use windows::{
    core::{self, Interface, BOOL},
    Foundation::TypedEventHandler,
    Graphics::{
        Capture::*,
        DirectX::{Direct3D11::IDirect3DDevice, DirectXPixelFormat},
        SizeInt32,
    },
    Wdk::System::SystemServices::RtlGetVersion,
    Win32::{
        Devices::Display::*,
        Foundation::{HANDLE, HMODULE, LPARAM, RECT, RPC_E_CHANGED_MODE},
        Graphics::{
            Direct3D::D3D_DRIVER_TYPE_HARDWARE,
            Direct3D11::*,
            Dxgi::{Common::*, *},
            Gdi::*,
        },
        System::{
            Performance::{QueryPerformanceCounter, QueryPerformanceFrequency},
            StationsAndDesktops::*,
            SystemInformation::OSVERSIONINFOW,
            WinRT::{
                Direct3D11::*, Graphics::Capture::IGraphicsCaptureItemInterop, RoInitialize,
                RoUninitialize, RO_INIT_MULTITHREADED,
            },
        },
        UI::{
            HiDpi::*,
            WindowsAndMessaging::{
                GetSystemMetrics, MONITORINFOF_PRIMARY, SM_REMOTECONTROL, SM_REMOTESESSION,
            },
        },
    },
};

// Refuse simultaneous requests instead of multiplying GPU resources. No globals
// retain frames, monitor catalogs, or device/session objects.
static CAPTURE_LOCK: Mutex<()> = Mutex::new(());

fn map_error(error: core::Error) -> CaptureError {
    match error.code() {
        DXGI_ERROR_DEVICE_REMOVED
        | DXGI_ERROR_DEVICE_RESET
        | DXGI_ERROR_DEVICE_HUNG
        | DXGI_ERROR_DRIVER_INTERNAL_ERROR => CaptureError::DeviceLost,
        _ => CaptureError::CaptureUnavailable,
    }
}

struct Apartment;
impl Apartment {
    fn enter() -> Result<Self> {
        unsafe { RoInitialize(RO_INIT_MULTITHREADED) }.map_err(|e| {
            // Caller must use a blocking MTA worker, not a WebView STA thread.
            if e.code() == RPC_E_CHANGED_MODE {
                CaptureError::CaptureUnavailable
            } else {
                map_error(e)
            }
        })?;
        Ok(Self)
    }
}
impl Drop for Apartment {
    fn drop(&mut self) {
        unsafe { RoUninitialize() };
    }
}

struct DpiScope(DPI_AWARENESS_CONTEXT);
impl DpiScope {
    fn enter() -> Result<Self> {
        let old =
            unsafe { SetThreadDpiAwarenessContext(DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2) };
        if old.0.is_null() {
            return Err(CaptureError::CaptureUnavailable);
        }
        Ok(Self(old))
    }
}
impl Drop for DpiScope {
    fn drop(&mut self) {
        unsafe { SetThreadDpiAwarenessContext(self.0) };
    }
}

struct Desktop(HDESK);
impl Drop for Desktop {
    fn drop(&mut self) {
        let _ = unsafe { CloseDesktop(self.0) };
    }
}

/// Default input desktop is required both before acquisition and at return. An
/// inaccessible secure desktop is NOT interpreted as the normal desktop. Remote
/// sessions/control are deliberately unsupported, not silently black screenshots.
fn check_desktop() -> Result<()> {
    if unsafe { GetSystemMetrics(SM_REMOTESESSION) != 0 || GetSystemMetrics(SM_REMOTECONTROL) != 0 }
    {
        return Err(CaptureError::RemoteSessionUnsupported);
    }
    let desktop = Desktop(
        unsafe { OpenInputDesktop(DESKTOP_CONTROL_FLAGS(0), false, DESKTOP_READOBJECTS) }
            .map_err(|_| CaptureError::DesktopUnavailable)?,
    );
    let mut name = [0u16; 128];
    let mut needed = 0;
    unsafe {
        GetUserObjectInformationW(
            HANDLE(desktop.0 .0),
            UOI_NAME,
            Some(name.as_mut_ptr().cast()),
            size_of_val(&name) as u32,
            Some(&mut needed),
        )
    }
    .map_err(|_| CaptureError::DesktopUnavailable)?;
    if needed == 0
        || needed as usize > size_of_val(&name)
        || !wide(&name).eq_ignore_ascii_case("Default")
    {
        return Err(CaptureError::DesktopUnavailable);
    }
    Ok(())
}

fn supported() -> Result<()> {
    let mut version = OSVERSIONINFOW {
        dwOSVersionInfoSize: size_of::<OSVERSIONINFOW>() as u32,
        ..Default::default()
    };
    if unsafe { RtlGetVersion(&mut version) }.0 < 0
        || version.dwMajorVersion < 10
        || version.dwBuildNumber < 18362
    {
        return Err(CaptureError::UnsupportedWindows);
    }
    if !GraphicsCaptureSession::IsSupported().map_err(|_| CaptureError::UnsupportedWindows)? {
        return Err(CaptureError::UnsupportedWindows);
    }
    Ok(())
}

fn wide(value: &[u16]) -> String {
    String::from_utf16_lossy(&value[..value.iter().position(|v| *v == 0).unwrap_or(value.len())])
}

struct NativeMonitor {
    public: Monitor,
    handle: HMONITOR,
    unsupported: bool,
}
struct Snapshot {
    catalog: MonitorCatalog,
    native: Vec<NativeMonitor>,
}
struct EnumState {
    monitors: Vec<(HMONITOR, MONITORINFOEXW)>,
    error: Option<CaptureError>,
}

unsafe extern "system" fn enum_monitor(
    handle: HMONITOR,
    _: HDC,
    _: *mut RECT,
    context: LPARAM,
) -> BOOL {
    // The pointer is a live stack EnumState for the synchronous enumeration call.
    let state = unsafe { &mut *(context.0 as *mut EnumState) };
    if state.monitors.len() >= MAX_MONITORS {
        state.error = Some(CaptureError::TooManyMonitors);
        return BOOL(0);
    }
    let mut info = MONITORINFOEXW::default();
    info.monitorInfo.cbSize = size_of::<MONITORINFOEXW>() as u32;
    if !unsafe { GetMonitorInfoW(handle, &mut info.monitorInfo) }.as_bool() {
        state.error = Some(CaptureError::CaptureUnavailable);
        return BOOL(0);
    }
    state.monitors.push((handle, info));
    BOOL(1)
}

/// QueryDisplayConfig is required so device renumbering cannot retarget capture.
/// Bounded retries handle one hotplug race; persistent churn fails closed.
fn display_paths() -> Result<Vec<DISPLAYCONFIG_PATH_INFO>> {
    for _ in 0..3 {
        let (mut path_count, mut mode_count) = (0, 0);
        let status = unsafe {
            GetDisplayConfigBufferSizes(QDC_ONLY_ACTIVE_PATHS, &mut path_count, &mut mode_count)
        };
        if status.0 != 0 {
            return Err(CaptureError::CaptureUnavailable);
        }
        if path_count > 256 || mode_count > 1024 {
            return Err(CaptureError::SizeLimit);
        }
        let mut paths = vec![DISPLAYCONFIG_PATH_INFO::default(); path_count as usize];
        let mut modes = vec![DISPLAYCONFIG_MODE_INFO::default(); mode_count as usize];
        let status = unsafe {
            QueryDisplayConfig(
                QDC_ONLY_ACTIVE_PATHS,
                &mut path_count,
                paths.as_mut_ptr(),
                &mut mode_count,
                modes.as_mut_ptr(),
                None,
            )
        };
        if status.0 == 122 {
            continue;
        } // ERROR_INSUFFICIENT_BUFFER: topology changed.
        if status.0 != 0 {
            return Err(CaptureError::CaptureUnavailable);
        }
        if path_count as usize > paths.len() {
            return Err(CaptureError::TopologyChanged);
        }
        paths.truncate(path_count as usize);
        return Ok(paths);
    }
    Err(CaptureError::TopologyChanged)
}

fn source_name(path: &DISPLAYCONFIG_PATH_INFO) -> Result<String> {
    let mut packet = DISPLAYCONFIG_SOURCE_DEVICE_NAME::default();
    packet.header = DISPLAYCONFIG_DEVICE_INFO_HEADER {
        r#type: DISPLAYCONFIG_DEVICE_INFO_GET_SOURCE_NAME,
        size: size_of_val(&packet) as u32,
        adapterId: path.sourceInfo.adapterId,
        id: path.sourceInfo.id,
    };
    if unsafe { DisplayConfigGetDeviceInfo(&mut packet.header) } != 0 {
        return Err(CaptureError::CaptureUnavailable);
    }
    Ok(wide(&packet.viewGdiDeviceName))
}

fn target(path: &DISPLAYCONFIG_PATH_INFO) -> Result<(String, bool)> {
    let mut name = DISPLAYCONFIG_TARGET_DEVICE_NAME::default();
    name.header = DISPLAYCONFIG_DEVICE_INFO_HEADER {
        r#type: DISPLAYCONFIG_DEVICE_INFO_GET_TARGET_NAME,
        size: size_of_val(&name) as u32,
        adapterId: path.targetInfo.adapterId,
        id: path.targetInfo.id,
    };
    if unsafe { DisplayConfigGetDeviceInfo(&mut name.header) } != 0 {
        return Err(CaptureError::CaptureUnavailable);
    }
    let device_path = wide(&name.monitorDevicePath).to_lowercase();
    if device_path.is_empty() || !path.targetInfo.targetAvailable.as_bool() {
        return Err(CaptureError::CaptureUnavailable);
    }
    let mut color = DISPLAYCONFIG_GET_ADVANCED_COLOR_INFO::default();
    color.header = DISPLAYCONFIG_DEVICE_INFO_HEADER {
        r#type: DISPLAYCONFIG_DEVICE_INFO_GET_ADVANCED_COLOR_INFO,
        size: size_of_val(&color) as u32,
        adapterId: path.targetInfo.adapterId,
        id: path.targetInfo.id,
    };
    if unsafe { DisplayConfigGetDeviceInfo(&mut color.header) } != 0 {
        // Cannot establish SDR; don't risk a washed-out or ambiguous HDR frame.
        return Err(CaptureError::UnsupportedDisplayMode);
    }
    // DISPLAYCONFIG_GET_ADVANCED_COLOR_INFO bit 1 = advancedColorEnabled.
    let hdr = unsafe { color.Anonymous.value } & 2 != 0;
    let unsupported = hdr
        || path.targetInfo.rotation != DISPLAYCONFIG_ROTATION_IDENTITY
        || path.targetInfo.outputTechnology == DISPLAYCONFIG_OUTPUT_TECHNOLOGY_INDIRECT_VIRTUAL;
    Ok((device_path, unsupported))
}

fn snapshot() -> Result<Snapshot> {
    let _dpi = DpiScope::enter()?;
    let paths = display_paths()?;
    let sources = paths
        .iter()
        .map(|p| source_name(p).map(|name| (name, p)))
        .collect::<Result<Vec<_>>>()?;
    let mut state = EnumState {
        monitors: Vec::new(),
        error: None,
    };
    let ok = unsafe {
        EnumDisplayMonitors(
            None,
            None,
            Some(enum_monitor),
            LPARAM(&mut state as *mut _ as isize),
        )
    }
    .as_bool();
    if let Some(error) = state.error {
        return Err(error);
    }
    if !ok {
        return Err(CaptureError::CaptureUnavailable);
    }
    let mut native = Vec::new();
    for (handle, info) in state.monitors {
        let device = wide(&info.szDevice);
        let matches = sources
            .iter()
            .filter(|(source, _)| source.eq_ignore_ascii_case(&device))
            .map(|(_, p)| *p)
            .collect::<Vec<_>>();
        if matches.is_empty() {
            return Err(CaptureError::TopologyChanged);
        }
        let mut ids = Vec::new();
        let mut unsupported = matches.len() != 1; // cloned displays cannot be identified uniquely by HMONITOR.
        for path in matches {
            let (id, mode_unsupported) = target(path)?;
            ids.push(id);
            unsupported |= mode_unsupported;
        }
        ids.sort();
        // GetMonitorInfo's device identifies the source-to-target mapping only.
        // Hash target device paths, NOT \\.\DISPLAYn, adapter LUID, or ordinal.
        let id = policy::hash_parts(
            std::iter::once(b"fish-monitor-id-v1".as_slice())
                .chain(ids.iter().map(|s| s.as_bytes())),
        );
        let rect = info.monitorInfo.rcMonitor;
        let width = u32::try_from(i64::from(rect.right) - i64::from(rect.left))
            .map_err(|_| CaptureError::SizeLimit)?;
        let height = u32::try_from(i64::from(rect.bottom) - i64::from(rect.top))
            .map_err(|_| CaptureError::SizeLimit)?;
        policy::raw_size(width, height)?;
        let (mut dpi_x, mut dpi_y) = (0, 0);
        unsafe { GetDpiForMonitor(handle, MDT_EFFECTIVE_DPI, &mut dpi_x, &mut dpi_y) }
            .map_err(map_error)?;
        if dpi_x == 0 || dpi_y == 0 {
            return Err(CaptureError::CaptureUnavailable);
        }
        native.push(NativeMonitor {
            public: Monitor {
                number: 0,
                id,
                name: String::new(),
                width,
                height,
                x: rect.left,
                y: rect.top,
                scale_factor: f64::from(dpi_x) / 96.0,
                primary: info.monitorInfo.dwFlags & MONITORINFOF_PRIMARY != 0,
            },
            handle,
            unsupported,
        });
    }
    let catalog = policy::catalog(native.iter().map(|n| n.public.clone()).collect())?;
    Ok(Snapshot { catalog, native })
}

pub(crate) fn list_monitors() -> Result<MonitorCatalog> {
    check_desktop()?;
    let _apartment = Apartment::enter()?;
    supported()?;
    let result = snapshot()?.catalog;
    check_desktop()?;
    Ok(result)
}

struct CaptureResources {
    pool: Direct3D11CaptureFramePool,
    session: Option<GraphicsCaptureSession>,
    item: GraphicsCaptureItem,
    arrived_token: Option<i64>,
    closed_token: Option<i64>,
}
impl CaptureResources {
    // Caller releases the retained WGC frame and its surface/texture BEFORE this
    // call. Close performs synchronous service RPC; holding a borrowed frame
    // across it can deadlock shutdown even with a free-threaded frame pool.
    fn stop(&mut self) -> Result<()> {
        if let Some(token) = self.arrived_token.take() {
            let _ = self.pool.RemoveFrameArrived(token);
        }
        if let Some(token) = self.closed_token.take() {
            let _ = self.item.RemoveClosed(token);
        }
        if let Some(session) = self.session.take() {
            session.Close().map_err(map_error)?;
        }
        Ok(())
    }
}
impl Drop for CaptureResources {
    fn drop(&mut self) {
        let _ = self.stop();
        let _ = self.pool.Close();
    }
}
struct Frame(Direct3D11CaptureFrame);
impl Drop for Frame {
    fn drop(&mut self) {
        let _ = self.0.Close();
    }
}
struct Mapped<'a> {
    context: &'a ID3D11DeviceContext,
    texture: &'a ID3D11Texture2D,
}
impl Drop for Mapped<'_> {
    fn drop(&mut self) {
        unsafe { self.context.Unmap(self.texture, 0) };
    }
}
struct Context(ID3D11DeviceContext);
impl Drop for Context {
    fn drop(&mut self) {
        unsafe {
            self.0.ClearState();
            self.0.Flush();
        }
    }
}

fn qpc_time() -> Result<i64> {
    let (mut counter, mut frequency) = (0, 0);
    unsafe {
        QueryPerformanceCounter(&mut counter).map_err(map_error)?;
        QueryPerformanceFrequency(&mut frequency).map_err(map_error)?;
    }
    if frequency <= 0 {
        return Err(CaptureError::CaptureUnavailable);
    }
    i64::try_from(i128::from(counter) * 10_000_000 / i128::from(frequency))
        .map_err(|_| CaptureError::CaptureUnavailable)
}

pub(crate) fn capture(request: CaptureRequest, cancel: Arc<AtomicBool>) -> Result<CaptureFrame> {
    let _single = CAPTURE_LOCK.try_lock().map_err(|_| CaptureError::Busy)?;
    let budget = Budget::new(&cancel);
    budget.check()?;
    check_desktop()?;
    let _apartment = Apartment::enter()?;
    supported()?;
    let initial = snapshot()?;
    let (monitor, crop) = policy::validate(&request, &initial.catalog)?;
    let selected = initial
        .native
        .iter()
        .find(|m| m.public.id == monitor.id)
        .ok_or(CaptureError::InvalidMonitor)?;
    if selected.unsupported {
        return Err(CaptureError::UnsupportedDisplayMode);
    }
    budget.check()?;
    let interop: IGraphicsCaptureItemInterop =
        core::factory::<GraphicsCaptureItem, IGraphicsCaptureItemInterop>().map_err(map_error)?;
    let item: GraphicsCaptureItem =
        unsafe { interop.CreateForMonitor(selected.handle) }.map_err(map_error)?;
    let size = item.Size().map_err(map_error)?;
    if size.Width != monitor.width as i32 || size.Height != monitor.height as i32 {
        return Err(CaptureError::TopologyChanged);
    }
    let (mut device, mut context) = (None, None);
    unsafe {
        D3D11CreateDevice(
            None,
            D3D_DRIVER_TYPE_HARDWARE,
            HMODULE::default(),
            D3D11_CREATE_DEVICE_BGRA_SUPPORT,
            None,
            D3D11_SDK_VERSION,
            Some(&mut device),
            None,
            Some(&mut context),
        )
    }
    .map_err(map_error)?;
    let device = device.ok_or(CaptureError::CaptureUnavailable)?;
    let context = Context(context.ok_or(CaptureError::CaptureUnavailable)?);
    // WGC's internal free-threaded producer can share this D3D device. Protect
    // immediate-context operations before exposing the device to the frame pool.
    let multithread: ID3D11Multithread = context.0.cast().map_err(map_error)?;
    let _previous_protection = unsafe { multithread.SetMultithreadProtected(true) };
    if !unsafe { multithread.GetMultithreadProtected() }.as_bool() {
        return Err(CaptureError::CaptureUnavailable);
    }
    let dxgi: IDXGIDevice = device.cast().map_err(map_error)?;
    let direct: IDirect3DDevice = unsafe { CreateDirect3D11DeviceFromDXGIDevice(&dxgi) }
        .map_err(map_error)?
        .cast()
        .map_err(map_error)?;
    let pool = Direct3D11CaptureFramePool::CreateFreeThreaded(
        &direct,
        DirectXPixelFormat::B8G8R8A8UIntNormalized,
        1,
        SizeInt32 {
            Width: size.Width,
            Height: size.Height,
        },
    )
    .map_err(map_error)?;
    // Guard the pool immediately, even when session creation/subscription fails.
    let mut resources = CaptureResources {
        pool,
        session: None,
        item,
        arrived_token: None,
        closed_token: None,
    };
    resources.session = Some(
        resources
            .pool
            .CreateCaptureSession(&resources.item)
            .map_err(map_error)?,
    );
    let (tx, rx) = mpsc::sync_channel(1);
    resources.arrived_token = Some(
        resources
            .pool
            .FrameArrived(&TypedEventHandler::new(move |_, _| {
                let _ = tx.try_send(());
                Ok(())
            }))
            .map_err(map_error)?,
    );
    let closed = Arc::new(AtomicBool::new(false));
    let closed_callback = Arc::clone(&closed);
    resources.closed_token = Some(
        resources
            .item
            .Closed(&TypedEventHandler::new(move |_, _| {
                closed_callback.store(true, Ordering::Release);
                Ok(())
            }))
            .map_err(map_error)?,
    );
    // Revalidate after device/pool setup: hotplug must not let a recycled
    // HMONITOR silently select a different output between lookup and StartCapture.
    let before_start = snapshot()?;
    policy::validate(&request, &before_start.catalog)?;
    if before_start
        .native
        .iter()
        .find(|m| m.public.id == monitor.id)
        .is_none_or(|m| m.handle != selected.handle || m.unsupported)
    {
        return Err(CaptureError::TopologyChanged);
    }
    // Keep Windows' capture border. Never request borderless-access or silence the
    // system indicator. Cursor remains the OS default (works on Windows 1903).
    check_desktop()?;
    budget.check()?;
    let began = qpc_time()?;
    resources
        .session
        .as_ref()
        .ok_or(CaptureError::CaptureUnavailable)?
        .StartCapture()
        .map_err(map_error)?;
    let frame = budget.wait(|slice| {
        check_desktop()?;
        if closed.load(Ordering::Acquire) {
            return Err(CaptureError::CaptureUnavailable);
        }
        unsafe { device.GetDeviceRemovedReason() }.map_err(|_| CaptureError::DeviceLost)?;
        match rx.recv_timeout(slice) {
            Ok(()) => {
                let frame = Frame(resources.pool.TryGetNextFrame().map_err(map_error)?);
                if frame.0.SystemRelativeTime().map_err(map_error)?.Duration < began {
                    // A frame predating this new session is not a fresh answer.
                    return Err(CaptureError::CaptureUnavailable);
                }
                Ok(Some(frame))
            }
            Err(mpsc::RecvTimeoutError::Timeout) => Ok(None),
            Err(mpsc::RecvTimeoutError::Disconnected) => Err(CaptureError::CaptureUnavailable),
        }
    })?;
    let captured_at = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_err(|_| CaptureError::CaptureUnavailable)?
        .as_millis();
    // Only this first retained frame is consumed. Copy it once to our own crop
    // staging texture, then release the WGC frame before stopping the session.
    // The one-buffer pool cannot hand out another frame while this one is held.
    check_desktop()?;
    let content = frame.0.ContentSize().map_err(map_error)?;
    if content.Width != size.Width || content.Height != size.Height {
        return Err(CaptureError::TopologyChanged);
    }
    let surface = frame.0.Surface().map_err(map_error)?;
    let access: IDirect3DDxgiInterfaceAccess = surface.cast().map_err(map_error)?;
    let texture: ID3D11Texture2D = unsafe { access.GetInterface() }.map_err(map_error)?;
    let mut description = D3D11_TEXTURE2D_DESC::default();
    unsafe { texture.GetDesc(&mut description) };
    if description.Width != monitor.width
        || description.Height != monitor.height
        || description.Format != DXGI_FORMAT_B8G8R8A8_UNORM
        || description.SampleDesc.Count != 1
    {
        return Err(CaptureError::UnsupportedDisplayMode);
    }
    let staging_desc = D3D11_TEXTURE2D_DESC {
        Width: crop.width,
        Height: crop.height,
        MipLevels: 1,
        ArraySize: 1,
        Format: DXGI_FORMAT_B8G8R8A8_UNORM,
        SampleDesc: DXGI_SAMPLE_DESC {
            Count: 1,
            Quality: 0,
        },
        Usage: D3D11_USAGE_STAGING,
        CPUAccessFlags: D3D11_CPU_ACCESS_READ.0 as u32,
        ..Default::default()
    };
    let mut staging = None;
    unsafe { device.CreateTexture2D(&staging_desc, None, Some(&mut staging)) }
        .map_err(map_error)?;
    let staging = staging.ok_or(CaptureError::CaptureUnavailable)?;
    let region = D3D11_BOX {
        left: crop.x,
        top: crop.y,
        front: 0,
        right: crop.x + crop.width,
        bottom: crop.y + crop.height,
        back: 1,
    };
    unsafe {
        context
            .0
            .CopySubresourceRegion(&staging, 0, 0, 0, 0, &texture, 0, Some(&region));
        context.0.Flush();
    }
    // Copy commands retain their own source reference until execution completes;
    // our COM wrappers and borrowed WGC frame need not keep capture alive.
    drop(texture);
    drop(access);
    drop(surface);
    drop(frame);
    resources.stop()?;
    drop(resources);
    budget.check()?;
    let (mapped, mapped_guard) = budget.wait(|slice| {
        check_desktop()?;
        unsafe { device.GetDeviceRemovedReason() }.map_err(|_| CaptureError::DeviceLost)?;
        let mut mapped = D3D11_MAPPED_SUBRESOURCE::default();
        match unsafe {
            context.0.Map(
                &staging,
                0,
                D3D11_MAP_READ,
                D3D11_MAP_FLAG_DO_NOT_WAIT.0 as u32,
                Some(&mut mapped),
            )
        } {
            // Guard immediately: wait() may reject a just-mapped result when
            // cancellation/deadline races this poll; that path must still Unmap.
            Ok(()) => Ok(Some((
                mapped,
                Mapped {
                    context: &context.0,
                    texture: &staging,
                },
            ))),
            Err(e) if e.code() == DXGI_ERROR_WAS_STILL_DRAWING => {
                std::thread::sleep(slice);
                Ok(None)
            }
            Err(e) => Err(map_error(e)),
        }
    })?;
    let pitch = mapped.RowPitch as usize;
    let len = pitch
        .checked_mul(crop.height as usize - 1)
        .and_then(|v| v.checked_add(crop.width as usize * 4))
        .ok_or(CaptureError::SizeLimit)?;
    // Bound driver-provided stride too, before constructing a slice. Copy staging
    // is crop-sized; no full desktop bitmap or GDI image ever enters CPU memory.
    if mapped.pData.is_null()
        || pitch < crop.width as usize * 4
        || len > MAX_RAW_PIXELS as usize * 8
    {
        return Err(CaptureError::SizeLimit);
    }
    let pixels = unsafe { std::slice::from_raw_parts(mapped.pData.cast::<u8>(), len) };
    let (data, width, height) =
        policy::encode_bgra(pixels, crop.width, crop.height, pitch, &budget)?;
    drop(mapped_guard);
    drop(staging);
    // Do not return an image acquired during topology or secure-desktop changes.
    budget.check()?;
    let current = snapshot()?;
    let _ = policy::validate(&request, &current.catalog)?;
    if current
        .native
        .iter()
        .find(|n| n.public.id == monitor.id)
        .is_none_or(|n| n.unsupported || n.handle != selected.handle)
    {
        return Err(CaptureError::UnsupportedDisplayMode);
    }
    unsafe { device.GetDeviceRemovedReason() }.map_err(|_| CaptureError::DeviceLost)?;
    check_desktop()?;
    budget.check()?;
    Ok(CaptureFrame {
        data,
        media_type: "image/jpeg".into(),
        width,
        height,
        original_width: monitor.width,
        original_height: monitor.height,
        crop,
        captured_at: u64::try_from(captured_at).map_err(|_| CaptureError::CaptureUnavailable)?,
    })
}
