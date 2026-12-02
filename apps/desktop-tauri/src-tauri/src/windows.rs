//! Windows-only presentation owner. Business state and credentials never enter
//! this module. Public methods can be called from commands/background tasks;
//! native changes execute on the window thread without holding `state`.
use crate::geometry::{self, Bounds};
use serde_json::{json, Value};
use std::sync::{
    atomic::{AtomicBool, AtomicU32, Ordering},
    Arc, Mutex, Weak,
};
use tauri::{
    menu::{Menu, MenuItem, PredefinedMenuItem},
    tray::{MouseButton, MouseButtonState, TrayIcon, TrayIconBuilder, TrayIconEvent},
    webview::{Color, NewWindowResponse, PageLoadEvent, PermissionResponse, WebviewBuilder},
    window::WindowBuilder,
    AppHandle, Emitter, LogicalPosition, LogicalSize, Manager, PhysicalPosition, PhysicalSize,
    Rect, Webview, WebviewUrl, WebviewWindowBuilder, Window, WindowEvent,
};
use windows::Win32::{
    Foundation::{HWND, LPARAM, LRESULT, POINT, RECT, WPARAM},
    Graphics::Gdi::{
        CombineRgn, CreateRectRgn, DeleteObject, GetMonitorInfoW, MonitorFromRect, SetWindowRgn,
        HGDIOBJ, MONITORINFO, MONITOR_DEFAULTTONEAREST, RGN_OR,
    },
    UI::{
        Input::KeyboardAndMouse::{GetAsyncKeyState, ReleaseCapture, VK_LBUTTON, VK_RBUTTON},
        Shell::{DefSubclassProc, RemoveWindowSubclass, SetWindowSubclass},
        WindowsAndMessaging::{
            GetCursorPos, GetForegroundWindow, GetSystemMetrics, GetWindowDisplayAffinity,
            GetWindowRect, IsIconic, IsWindowVisible, PostMessageW, SetWindowDisplayAffinity,
            SetWindowPos, ShowWindow, HTCAPTION, SM_SWAPBUTTON, SWP_NOACTIVATE, SWP_NOZORDER,
            SW_SHOWNOACTIVATE, WDA_EXCLUDEFROMCAPTURE, WM_ACTIVATE, WM_APP, WM_DISPLAYCHANGE,
            WM_EXITSIZEMOVE, WM_MOVING, WM_NCACTIVATE, WM_NCDESTROY, WM_NCLBUTTONDOWN,
            WM_SETTINGCHANGE,
        },
    },
};

const STATE_EVENT: &str = "fish:window-state";
const RESTORE_MESSAGE: u32 = WM_APP + 0x431;
const SUBCLASS_ID: usize = 0x46495348;
const UPDATE_RESTORE: u32 = 1;
const UPDATE_LAYOUT: u32 = 2;
const UPDATE_SHAPE: u32 = 4;
const UPDATE_RESIZE: u32 = 8;
const UPDATE_VISIBILITY: u32 = 16;
const HIDE_CHAT: u32 = 32;
const HIDE_SETTINGS: u32 = 64;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum Mode {
    Compact,
    Reading,
}
impl Mode {
    fn name(self) -> &'static str {
        if self == Self::Compact {
            "compact"
        } else {
            "reading"
        }
    }
}

struct WindowState {
    mode: Mode,
    anchor: String,
    chat_visible: bool,
    chat_focused: bool,
    pet_occluded: bool,
    compact_region: Option<Vec<Bounds>>,
    pet_region: Option<Vec<Bounds>>,
    drag_armed: bool,
    drag_started: bool,
}
struct Inner {
    app: AppHandle,
    pet: Window,
    compact: Window,
    reader: Window,
    settings: Window,
    chat: Webview,
    menu: Menu<tauri::Wry>,
    tray: Mutex<Option<TrayIcon>>,
    state: Mutex<WindowState>,
    ui_thread: std::thread::ThreadId,
    quitting: AtomicBool,
    layout_running: AtomicBool,
    shape_running: AtomicBool,
    changing_mode: AtomicBool,
    restore_queued: AtomicBool,
    pending_updates: AtomicU32,
    pet_hwnd: isize,
    compact_hwnd: isize,
    reader_hwnd: isize,
}

#[derive(Clone)]
pub struct DesktopWindows(Arc<Inner>);
pub type WindowsController = DesktopWindows;

fn local_error(code: &str) -> tauri::Error {
    tauri::Error::Io(std::io::Error::other(code.to_owned()))
}
fn native_error() -> tauri::Error {
    tauri::Error::Io(std::io::Error::last_os_error())
}
fn native_handle(window: &Window) -> tauri::Result<HWND> {
    // Tauri and our direct Windows bindings need not use the same crate version.
    Ok(HWND(window.hwnd()?.0 as *mut std::ffi::c_void))
}
fn window_bounds(window: &Window) -> tauri::Result<Bounds> {
    let mut rect = RECT::default();
    unsafe { GetWindowRect(native_handle(window)?, &mut rect) }.map_err(|_| native_error())?;
    Ok(Bounds::new(
        rect.left,
        rect.top,
        rect.right - rect.left,
        rect.bottom - rect.top,
    ))
}
fn work_area(bounds: Bounds) -> tauri::Result<Bounds> {
    let rect = RECT {
        left: bounds.x,
        top: bounds.y,
        right: bounds.right(),
        bottom: bounds.bottom(),
    };
    let monitor = unsafe { MonitorFromRect(&rect, MONITOR_DEFAULTTONEAREST) };
    let mut info = MONITORINFO {
        cbSize: std::mem::size_of::<MONITORINFO>() as u32,
        ..Default::default()
    };
    if !unsafe { GetMonitorInfoW(monitor, &mut info) }.as_bool() {
        return Err(native_error());
    }
    let area = info.rcWork;
    Ok(Bounds::new(
        area.left,
        area.top,
        area.right - area.left,
        area.bottom - area.top,
    ))
}
fn set_bounds(window: &Window, bounds: Bounds) -> tauri::Result<()> {
    if window_bounds(window)? == bounds {
        return Ok(());
    }
    unsafe {
        SetWindowPos(
            native_handle(window)?,
            None,
            bounds.x,
            bounds.y,
            bounds.width,
            bounds.height,
            SWP_NOACTIVATE | SWP_NOZORDER,
        )
    }
    .map_err(|_| native_error())
}
fn start_native_drag(window: &Window) -> tauri::Result<()> {
    // Do not begin a modal drag from a stale queued pointer move after release.
    let button = if unsafe { GetSystemMetrics(SM_SWAPBUTTON) } != 0 {
        VK_RBUTTON
    } else {
        VK_LBUTTON
    };
    if unsafe { GetAsyncKeyState(button.0 as i32) } >= 0 {
        return Ok(());
    }
    let mut point = POINT::default();
    unsafe { GetCursorPos(&mut point) }.map_err(|_| native_error())?;
    let hwnd = native_handle(window)?;
    unsafe {
        // No capture is normal; ReleaseCapture's false return is not an error.
        let _ = ReleaseCapture();
        PostMessageW(
            Some(hwnd),
            WM_NCLBUTTONDOWN,
            WPARAM(HTCAPTION as usize),
            LPARAM(crate::window_messages::caption_coordinates(
                point.x, point.y,
            )),
        )
        .map_err(|_| native_error())?;
    }
    Ok(())
}

fn show_inactive(window: &Window) -> tauri::Result<()> {
    unsafe {
        let _ = ShowWindow(native_handle(window)?, SW_SHOWNOACTIVATE);
    }
    Ok(())
}
fn allow_page(url: &tauri::Url, page: &str) -> bool {
    // Explicitly choose HTTP in every builder: HTTPS *.localhost would otherwise
    // be a network origin, not our registered local protocol.
    url.scheme() == "http"
        && url.host_str() == Some("tauri.localhost")
        && url.port().is_none()
        && url.username().is_empty()
        && url.password().is_none()
        && url.query().is_none()
        && url.fragment().is_none()
        && url.path() == format!("/ui/{page}.html")
}
fn colors(theme: &str) -> tauri::Result<(Color, Color)> {
    match theme {
        "light" => Ok((Color(252, 253, 253, 255), Color(249, 251, 252, 255))),
        "dark" => Ok((Color(36, 49, 62, 255), Color(23, 33, 42, 255))),
        _ => Err(local_error("INVALID_THEME")),
    }
}

impl DesktopWindows {
    /// Call from Tauri's setup hook, before entering the application event loop.
    pub fn create(app: &AppHandle, theme: &str, configured: bool) -> tauri::Result<Self> {
        let (reader_color, settings_color) = colors(theme)?;
        // A page can complete while subsequent WebViews are being constructed.
        // Remember readiness even before the managed owner exists.
        let pet_loaded = Arc::new(AtomicBool::new(false));
        let settings_loaded = Arc::new(AtomicBool::new(false));
        let pet_loaded_callback = pet_loaded.clone();
        let settings_loaded_callback = settings_loaded.clone();
        let pet_view = WebviewWindowBuilder::new(app, "pet", WebviewUrl::App("ui/pet.html".into()))
            .title("Fish Desktop")
            .inner_size(136., 166.)
            .visible(false)
            .focused(false)
            .decorations(false)
            .transparent(true)
            .resizable(false)
            .maximizable(false)
            .always_on_top(true)
            .skip_taskbar(true)
            .shadow(false)
            .devtools(false)
            .zoom_hotkeys_enabled(false)
            .use_https_scheme(false)
            .disable_drag_drop_handler()
            .initialization_script(crate::BRIDGE_JS)
            .on_navigation(|url| allow_page(url, "pet"))
            .on_new_window(|_, _| NewWindowResponse::Deny)
            .on_download(|_, _| false)
            .on_permission_request(|_, _| PermissionResponse::Deny)
            .on_page_load(move |webview, payload| {
                if matches!(payload.event(), PageLoadEvent::Finished) {
                    pet_loaded_callback.store(true, Ordering::Release);
                    if let Some(owner) = webview.app_handle().try_state::<DesktopWindows>() {
                        let _ = owner.pet_ready();
                    }
                }
            })
            .build()?;
        let compact = WindowBuilder::new(app, "compact")
            .title("Fish Desktop · 对话")
            .inner_size(384., 500.)
            .visible(false)
            .decorations(false)
            .transparent(true)
            .resizable(false)
            .maximizable(false)
            .always_on_top(true)
            .skip_taskbar(true)
            .shadow(false)
            .build()?;
        let reader = WindowBuilder::new(app, "reader")
            .title("Fish Desktop · 阅读")
            .inner_size(760., 820.)
            .visible(false)
            .decorations(false)
            .resizable(true)
            .always_on_top(false)
            .skip_taskbar(false)
            .background_color(reader_color)
            .build()?;
        let chat = compact.add_child(
            WebviewBuilder::new("chat", WebviewUrl::App("ui/chat.html".into()))
                .transparent(true)
                .devtools(false)
                .zoom_hotkeys_enabled(false)
                .use_https_scheme(false)
                .disable_drag_drop_handler()
                .initialization_script(crate::BRIDGE_JS)
                .on_navigation(|url| allow_page(url, "chat"))
                .on_new_window(|_, _| NewWindowResponse::Deny)
                .on_download(|_, _| false)
                .on_permission_request(|_, _| PermissionResponse::Deny)
                .on_page_load(|webview, payload| {
                    if matches!(payload.event(), PageLoadEvent::Finished) {
                        let _ = webview.app_handle().emit(STATE_EVENT, ());
                    }
                }),
            LogicalPosition::new(0., 0.),
            LogicalSize::new(384., 500.),
        )?;
        let settings_view =
            WebviewWindowBuilder::new(app, "settings", WebviewUrl::App("ui/settings.html".into()))
                .title("Fish Desktop · 设置")
                .inner_size(480., 640.)
                .visible(false)
                .decorations(false)
                .resizable(true)
                .background_color(settings_color)
                .devtools(false)
                .zoom_hotkeys_enabled(false)
                .use_https_scheme(false)
                .disable_drag_drop_handler()
                .initialization_script(crate::BRIDGE_JS)
                .on_navigation(|url| allow_page(url, "settings"))
                .on_new_window(|_, _| NewWindowResponse::Deny)
                .on_download(|_, _| false)
                .on_permission_request(|_, _| PermissionResponse::Deny)
                .on_page_load(move |webview, payload| {
                    if matches!(payload.event(), PageLoadEvent::Finished) && !configured {
                        settings_loaded_callback.store(true, Ordering::Release);
                        if let Some(owner) = webview.app_handle().try_state::<DesktopWindows>() {
                            let _ = owner.show_settings();
                        }
                    }
                })
                .build()?;
        let pet = app.get_window("pet").ok_or(tauri::Error::WindowNotFound)?;
        let settings = app
            .get_window("settings")
            .ok_or(tauri::Error::WindowNotFound)?;
        let show = MenuItem::with_id(app, "fish-show-chat", "打开对话", true, None::<&str>)?;
        let preferences = MenuItem::with_id(app, "fish-settings", "设置", true, None::<&str>)?;
        let separator = PredefinedMenuItem::separator(app)?;
        let quit = MenuItem::with_id(app, "fish-quit", "退出 Fish Desktop", true, None::<&str>)?;
        let menu = Menu::with_items(app, &[&show, &preferences, &separator, &quit])?;
        let pet_hwnd = native_handle(&pet)?.0 as isize;
        let compact_hwnd = native_handle(&compact)?.0 as isize;
        let reader_hwnd = native_handle(&reader)?.0 as isize;
        let owner = Self(Arc::new(Inner {
            app: app.clone(),
            pet,
            compact,
            reader,
            settings,
            chat,
            menu,
            tray: Mutex::new(None),
            state: Mutex::new(WindowState {
                mode: Mode::Compact,
                anchor: "side".into(),
                chat_visible: false,
                chat_focused: false,
                pet_occluded: false,
                compact_region: None,
                pet_region: None,
                drag_armed: false,
                drag_started: false,
            }),
            ui_thread: std::thread::current().id(),
            quitting: AtomicBool::new(false),
            layout_running: AtomicBool::new(false),
            shape_running: AtomicBool::new(false),
            changing_mode: AtomicBool::new(false),
            restore_queued: AtomicBool::new(false),
            pending_updates: AtomicU32::new(0),
            pet_hwnd,
            compact_hwnd,
            reader_hwnd,
        }));
        // Page callbacks may run before the setup caller has stored its own state.
        // Register our clone now so readiness callbacks always see this owner.
        let area = work_area(window_bounds(&owner.0.pet)?)?;
        let scale = owner.0.pet.scale_factor()?;
        set_bounds(
            &owner.0.pet,
            geometry::fit_bounds(
                Bounds::new(
                    area.right() - geometry::pixels(156., scale),
                    area.bottom() - geometry::pixels(186., scale),
                    geometry::pixels(136., scale),
                    geometry::pixels(166., scale),
                ),
                area,
            ),
        )?;
        owner.position_compact(false)?;
        owner.install_events();
        owner.install_native_hooks()?;
        owner.install_tray()?;
        owner.sync_layers()?;
        if !app.manage(owner.clone()) {
            return Err(local_error("WINDOWS_ALREADY_CREATED"));
        }
        if pet_loaded.load(Ordering::Acquire) {
            owner.pet_ready()?;
        }
        if settings_loaded.load(Ordering::Acquire) {
            owner.show_settings()?;
        }
        // Keep these handles alive through setup; Tauri owns them thereafter.
        drop((pet_view, settings_view));
        Ok(owner)
    }

    fn on_ui<T: Send + 'static>(
        &self,
        operation: impl FnOnce(Self) -> tauri::Result<T> + Send + 'static,
    ) -> tauri::Result<T> {
        if std::thread::current().id() == self.0.ui_thread {
            return operation(self.clone());
        }
        let owner = self.clone();
        let (send, receive) = std::sync::mpsc::sync_channel(1);
        self.0.app.run_on_main_thread(move || {
            let _ = send.send(operation(owner));
        })?;
        receive
            .recv()
            .map_err(|_| tauri::Error::FailedToReceiveMessage)?
    }
    fn notify(&self) {
        let _ = self.0.app.emit(STATE_EVENT, ());
    }
    pub fn snapshot_fields(&self) -> Value {
        let s = self.0.state.lock().unwrap();
        json!({"chatMode":s.mode.name(),"anchor":s.anchor,"chatVisible":s.chat_visible,"chatFocused":s.chat_focused})
    }
    pub fn active_chat(&self) -> Window {
        if self.0.state.lock().unwrap().mode == Mode::Compact {
            self.0.compact.clone()
        } else {
            self.0.reader.clone()
        }
    }
    fn native_chat_visibility(&self) -> (bool, bool) {
        let raw = if self.0.state.lock().unwrap().mode == Mode::Compact {
            self.0.compact_hwnd
        } else {
            self.0.reader_hwnd
        };
        let hwnd = HWND(raw as *mut std::ffi::c_void);
        // Reparenting does not move Tauri 2.12's per-window WebView focus cache.
        // Query the top-level foreground HWND instead of that stale cache.
        let visible = unsafe { IsWindowVisible(hwnd).as_bool() && !IsIconic(hwnd).as_bool() };
        let focused = visible && unsafe { GetForegroundWindow() } == hwnd;
        (visible, focused)
    }
    pub fn is_chat_focused_visible(&self) -> bool {
        let (visible, focused) = self.native_chat_visibility();
        visible && focused
    }
    fn refresh_visibility(&self) {
        let (visible, focused) = self.native_chat_visibility();
        let changed = {
            let mut s = self.0.state.lock().unwrap();
            let changed = s.chat_visible != visible || s.chat_focused != focused;
            s.chat_visible = visible;
            s.chat_focused = focused;
            changed
        };
        if changed {
            self.notify();
        }
    }
    fn pet_ready(&self) -> tauri::Result<()> {
        self.on_ui(|owner| {
            owner.sync_layers()?;
            owner.sync_pet_shape()?;
            let occluded = owner.0.state.lock().unwrap().pet_occluded;
            if !occluded {
                show_inactive(&owner.0.pet)?;
            }
            owner.notify();
            Ok(())
        })
    }
    pub fn show_chat(&self) -> tauri::Result<()> {
        self.on_ui(|owner| owner.show_chat_inner())
    }
    fn show_chat_inner(&self) -> tauri::Result<()> {
        self.position_compact(true)?;
        let window = self.active_chat();
        window.unminimize()?;
        window.show()?;
        self.notify(); // mode/anchor may change even when visibility was already true
        self.sync_pet_shape()?;
        window.set_focus()?;
        self.0.chat.set_focus()?;
        self.refresh_visibility();
        Ok(())
    }
    pub fn hide_chat(&self) -> tauri::Result<()> {
        self.on_ui(|owner| {
            owner.active_chat().hide()?;
            owner.sync_pet_shape()?;
            owner.refresh_visibility();
            Ok(())
        })
    }
    pub fn toggle_chat(&self) -> tauri::Result<()> {
        self.on_ui(|owner| {
            if owner.active_chat().is_visible()? {
                owner.hide_chat()
            } else {
                owner.show_chat_inner()
            }
        })
    }
    pub fn show_settings(&self) -> tauri::Result<()> {
        self.on_ui(|owner| {
            // Restore before reading bounds: minimized coordinates are sentinels.
            if owner.0.settings.is_minimized()? {
                owner.0.settings.unminimize()?;
            }
            let area = work_area(window_bounds(&owner.0.pet)?)?;
            let current = window_bounds(&owner.0.settings)?;
            owner.0.settings.set_min_size(None::<LogicalSize<f64>>)?;
            set_bounds(
                &owner.0.settings,
                geometry::fit_bounds(
                    Bounds::new(
                        area.x + (area.width - current.width) / 2,
                        area.y + (area.height - current.height) / 2,
                        current.width,
                        current.height,
                    ),
                    area,
                ),
            )?;
            owner.set_panel_minimum(&owner.0.settings, 360., area)?;
            owner.0.settings.unminimize()?;
            owner.0.settings.show()?;
            owner.sync_layers()?;
            owner.0.settings.set_focus()?;
            owner.notify();
            Ok(())
        })
    }
    pub fn hide_settings(&self) -> tauri::Result<()> {
        self.on_ui(|owner| {
            owner.0.settings.hide()?;
            owner.sync_layers()?;
            owner.notify();
            Ok(())
        })
    }
    pub fn toggle_reading(&self) -> tauri::Result<Value> {
        self.on_ui(|owner| owner.toggle_reading_inner())
    }
    fn toggle_reading_inner(&self) -> tauri::Result<Value> {
        if self.0.changing_mode.swap(true, Ordering::AcqRel) {
            return Err(local_error("BUSY"));
        }
        let old_mode = self.0.state.lock().unwrap().mode;
        let old_anchor = self.0.state.lock().unwrap().anchor.clone();
        let old_window = self.active_chat();
        let new_mode = if old_mode == Mode::Compact {
            Mode::Reading
        } else {
            Mode::Compact
        };
        let target = if new_mode == Mode::Compact {
            self.0.compact.clone()
        } else {
            self.0.reader.clone()
        };
        let result = (|| {
            old_window.hide()?;
            if new_mode == Mode::Reading {
                let pet = window_bounds(&self.0.pet)?;
                let area = work_area(pet)?;
                target.set_min_size(None::<LogicalSize<f64>>)?;
                set_bounds(
                    &target,
                    geometry::place_reader(pet, area, self.0.pet.scale_factor()?),
                )?;
                self.set_panel_minimum(&target, 400., area)?;
            }
            self.0.chat.reparent(&target)?;
            {
                let mut s = self.0.state.lock().unwrap();
                s.mode = new_mode;
                s.anchor = "side".into();
            }
            if new_mode == Mode::Compact {
                self.position_compact(true)?;
            }
            self.resize_chat()?;
            self.sync_layers()?;
            self.show_chat_inner()?;
            let size = target
                .inner_size()?
                .to_logical::<f64>(target.scale_factor()?);
            Ok(
                json!({"chatMode":new_mode.name(),"width":size.width.round() as u32,"height":size.height.round() as u32}),
            )
        })();
        if result.is_err() {
            let _ = target.hide();
            let _ = self.0.chat.reparent(&old_window);
            {
                let mut s = self.0.state.lock().unwrap();
                s.mode = old_mode;
                s.anchor = old_anchor;
            }
            let _ = self.resize_chat();
            let _ = self.sync_layers();
            let _ = self.show_chat_inner();
        }
        self.0.changing_mode.store(false, Ordering::Release);
        self.refresh_visibility();
        result
    }
    pub fn set_theme(&self, theme: &str) -> tauri::Result<()> {
        let (reader, settings) = colors(theme)?;
        self.on_ui(move |owner| {
            owner.0.reader.set_background_color(Some(reader))?;
            // Only settings is an opaque WebView; chat remains transparent when reparented.
            owner
                .0
                .app
                .get_webview_window("settings")
                .ok_or(tauri::Error::WindowNotFound)?
                .set_background_color(Some(settings))?;
            Ok(())
        })
    }
    pub fn move_pet(&self, action: &str) -> tauri::Result<()> {
        match action {
            "begin" => {
                let mut s = self.0.state.lock().unwrap();
                s.drag_armed = true;
                s.drag_started = false;
                Ok(())
            }
            "end" => {
                let mut s = self.0.state.lock().unwrap();
                s.drag_armed = false;
                s.drag_started = false;
                Ok(())
            }
            "move" => {
                let start = {
                    let mut s = self.0.state.lock().unwrap();
                    if s.drag_armed && !s.drag_started {
                        s.drag_started = true;
                        true
                    } else {
                        false
                    }
                };
                if !start {
                    return Ok(());
                }
                self.on_ui(|owner| {
                    // Tao posts WM_NCLBUTTONDOWN and returns before the modal move
                    // starts. Keep the latch until WM_EXITSIZEMOVE or explicit end.
                    // No mutex is held during the native call/message loop.
                    let result = start_native_drag(&owner.0.pet);
                    if result.is_err() {
                        let mut s = owner.0.state.lock().unwrap();
                        s.drag_armed = false;
                        s.drag_started = false;
                    }
                    result
                })
            }
            _ => Err(local_error("INVALID_DRAG")),
        }
    }
    pub fn start_dragging(&self, caller: &str) -> tauri::Result<()> {
        let caller = caller.to_owned();
        self.on_ui(move |owner| match caller.as_str() {
            "pet" => start_native_drag(&owner.0.pet),
            "chat" => start_native_drag(&owner.active_chat()),
            "settings" => start_native_drag(&owner.0.settings),
            _ => Err(local_error("IPC_DENIED")),
        })
    }
    /// Exclude every top-level app window before observation can advertise readiness.
    /// On older Windows this flag degrades to black rectangles; do not silently use it.
    pub fn exclude_from_capture(&self) -> tauri::Result<()> {
        self.on_ui(|owner| {
            let mut version = windows::Win32::System::SystemInformation::OSVERSIONINFOW::default();
            version.dwOSVersionInfoSize = std::mem::size_of_val(&version) as u32;
            unsafe { windows::Wdk::System::SystemServices::RtlGetVersion(&mut version) }
                .ok()
                .map_err(|_| local_error("CAPTURE_EXCLUSION_UNAVAILABLE"))?;
            if version.dwMajorVersion < 10 || version.dwBuildNumber < 19041 {
                return Err(local_error("CAPTURE_EXCLUSION_UNAVAILABLE"));
            }
            for window in [
                &owner.0.pet,
                &owner.0.compact,
                &owner.0.reader,
                &owner.0.settings,
            ] {
                let hwnd = native_handle(window)?;
                unsafe { SetWindowDisplayAffinity(hwnd, WDA_EXCLUDEFROMCAPTURE) }
                    .map_err(|_| local_error("CAPTURE_EXCLUSION_UNAVAILABLE"))?;
                let mut value = 0u32;
                unsafe { GetWindowDisplayAffinity(hwnd, &mut value) }
                    .map_err(|_| local_error("CAPTURE_EXCLUSION_UNAVAILABLE"))?;
                if value != WDA_EXCLUDEFROMCAPTURE.0 {
                    return Err(local_error("CAPTURE_EXCLUSION_UNAVAILABLE"));
                }
            }
            Ok(())
        })
    }

    pub fn begin_quit(&self) {
        self.0.quitting.store(true, Ordering::Release);
    }
    pub fn show_menu(&self) -> tauri::Result<()> {
        self.on_ui(|owner| owner.0.pet.popup_menu(&owner.0.menu))
    }
    pub fn restore_windows(&self) -> tauri::Result<()> {
        self.on_ui(|owner| owner.restore_windows_inner())
    }
    fn restore_windows_inner(&self) -> tauri::Result<()> {
        let old_anchor = self.0.state.lock().unwrap().anchor.clone();
        for window in [
            &self.0.pet,
            &self.0.compact,
            &self.0.reader,
            &self.0.settings,
        ] {
            // Minimized windows have sentinel coordinates (-32000, -32000).
            // Do not turn that sentinel rectangle into their restored bounds.
            if window.is_minimized()? {
                continue;
            }
            let bounds = window_bounds(window)?;
            let area = work_area(bounds)?;
            window.set_min_size(None::<LogicalSize<f64>>)?;
            set_bounds(window, geometry::fit_bounds(bounds, area))?;
            if window.label() == "reader" || window.label() == "settings" {
                self.set_panel_minimum(
                    window,
                    if window.label() == "reader" {
                        400.
                    } else {
                        360.
                    },
                    area,
                )?;
            }
        }
        self.position_compact(false)?;
        self.resize_chat()?;
        self.sync_pet_shape()?;
        self.refresh_visibility();
        if self.0.state.lock().unwrap().anchor != old_anchor {
            self.notify();
        }
        Ok(())
    }
    fn set_panel_minimum(&self, window: &Window, width: f64, area: Bounds) -> tauri::Result<()> {
        let scale = window.scale_factor()?;
        window.set_min_size(Some(PhysicalSize::new(
            geometry::pixels(width, scale).min(area.width).max(1) as u32,
            geometry::pixels(420., scale).min(area.height).max(1) as u32,
        )))
    }
    fn resize_chat(&self) -> tauri::Result<()> {
        let window = self.active_chat();
        if window.is_minimized()? {
            return Ok(());
        }
        self.0.chat.set_bounds(Rect {
            position: PhysicalPosition::new(0, 0).into(),
            size: window.inner_size()?.into(),
        })
    }
    fn position_compact(&self, force: bool) -> tauri::Result<()> {
        let (mode, visible) = {
            let s = self.0.state.lock().unwrap();
            (s.mode, s.chat_visible)
        };
        if mode != Mode::Compact || (!force && !visible) {
            return Ok(());
        }
        if self.0.layout_running.swap(true, Ordering::AcqRel) {
            return Ok(());
        }
        let result = (|| {
            let pet = window_bounds(&self.0.pet)?;
            let area = work_area(pet)?;
            let (bounds, anchor) = geometry::place_chat(pet, area, self.0.pet.scale_factor()?);
            self.0.state.lock().unwrap().anchor = anchor.into();
            set_bounds(&self.0.compact, bounds)?;
            let size = self.0.compact.inner_size()?;
            let shape = geometry::chat_shape(
                size.width as i32,
                size.height as i32,
                anchor,
                self.0.compact.scale_factor()?,
            );
            let changed = self.0.state.lock().unwrap().compact_region.as_ref() != Some(&shape);
            if changed {
                apply_region(&self.0.compact, Some(&shape))?;
                self.0.state.lock().unwrap().compact_region = Some(shape);
            }
            self.resize_chat()?;
            self.sync_pet_shape()?;
            Ok(())
        })();
        self.0.layout_running.store(false, Ordering::Release);
        result
    }
    fn sync_pet_shape(&self) -> tauri::Result<()> {
        if self.0.shape_running.swap(true, Ordering::AcqRel) {
            return Ok(());
        }
        let result = self.sync_pet_shape_inner();
        self.0.shape_running.store(false, Ordering::Release);
        result
    }
    fn sync_pet_shape_inner(&self) -> tauri::Result<()> {
        let (mode, anchor, previous, was_occluded) = {
            let s = self.0.state.lock().unwrap();
            (
                s.mode,
                s.anchor.clone(),
                s.pet_region.clone(),
                s.pet_occluded,
            )
        };
        let compact_visible = mode == Mode::Compact
            && self.0.compact.is_visible()?
            && !self.0.compact.is_minimized()?;
        let shape = if compact_visible {
            let chat = window_bounds(&self.0.compact)?;
            let size = self.0.compact.inner_size()?;
            let cover = geometry::chat_shape(
                size.width as i32,
                size.height as i32,
                &anchor,
                self.0.compact.scale_factor()?,
            );
            Some(geometry::pet_shape(
                window_bounds(&self.0.pet)?,
                chat,
                &cover,
            ))
        } else {
            None
        };
        let occluded = shape.as_ref().is_some_and(Vec::is_empty);
        if occluded {
            self.0.pet.hide()?;
        } else {
            if shape != previous || was_occluded {
                apply_region(&self.0.pet, shape.as_deref())?;
            }
            if was_occluded {
                show_inactive(&self.0.pet)?;
            }
        }
        {
            let mut s = self.0.state.lock().unwrap();
            s.pet_occluded = occluded;
            s.pet_region = shape;
        }
        Ok(())
    }
    fn sync_layers(&self) -> tauri::Result<()> {
        self.0.pet.set_always_on_top(true)?;
        self.0
            .compact
            .set_always_on_top(!self.0.settings.is_visible()?)?;
        self.0.reader.set_always_on_top(false)
    }
    fn install_events(&self) {
        for window in [
            &self.0.pet,
            &self.0.compact,
            &self.0.reader,
            &self.0.settings,
        ] {
            let weak = Arc::downgrade(&self.0);
            let label = window.label().to_owned();
            window.on_window_event(move |event| {
                let Some(inner) = weak.upgrade() else {
                    return;
                };
                let owner = DesktopWindows(inner);
                // Do not call window setters/getters in a Tauri event callback:
                // the runtime may still hold its listeners lock. Native posted
                // messages also run inside Windows' modal drag loop.
                match event {
                    WindowEvent::CloseRequested { api, .. } => {
                        if owner.0.quitting.load(Ordering::Acquire) {
                            return;
                        }
                        api.prevent_close();
                        if label == "pet" {
                            owner.begin_quit();
                            owner.0.app.exit(0);
                        } else {
                            owner.queue_update(if label == "settings" {
                                HIDE_SETTINGS
                            } else {
                                HIDE_CHAT
                            });
                        }
                    }
                    WindowEvent::Focused(_) => owner.queue_update(UPDATE_VISIBILITY),
                    WindowEvent::Moved(_) => {
                        if owner.0.changing_mode.load(Ordering::Acquire)
                            || owner.0.layout_running.load(Ordering::Acquire)
                            || owner.0.shape_running.load(Ordering::Acquire)
                        {
                            return;
                        }
                        let visible = {
                            let s = owner.0.state.lock().unwrap();
                            s.mode == Mode::Compact && s.chat_visible
                        };
                        if !visible {
                            return;
                        }
                        if label == "pet" {
                            owner.queue_update(UPDATE_LAYOUT);
                        } else if label == "compact" {
                            owner.queue_update(UPDATE_SHAPE);
                        }
                    }
                    WindowEvent::Resized(_) => {
                        if owner.0.layout_running.load(Ordering::Acquire)
                            || owner.0.changing_mode.load(Ordering::Acquire)
                        {
                            return;
                        }
                        let mode = owner.0.state.lock().unwrap().mode;
                        if (label == "compact" && mode == Mode::Compact)
                            || (label == "reader" && mode == Mode::Reading)
                        {
                            owner.queue_update(UPDATE_RESIZE | UPDATE_VISIBILITY);
                        }
                    }
                    WindowEvent::ScaleFactorChanged { .. } => owner.queue_update(UPDATE_RESTORE),
                    _ => (),
                }
            });
        }
    }
    fn install_tray(&self) -> tauri::Result<()> {
        let weak = Arc::downgrade(&self.0);
        let click = weak.clone();
        let icon = self
            .0
            .app
            .default_window_icon()
            .cloned()
            .ok_or_else(|| local_error("ICON_INVALID"))?;
        let tray = TrayIconBuilder::with_id("fish-tray")
            .tooltip("Fish Desktop")
            .icon(icon)
            .menu(&self.0.menu)
            .show_menu_on_left_click(false)
            .on_menu_event(move |_, event| {
                let Some(inner) = weak.upgrade() else {
                    return;
                };
                let owner = DesktopWindows(inner);
                match event.id.as_ref() {
                    "fish-show-chat" => {
                        let _ = owner.show_chat();
                    }
                    "fish-settings" => {
                        let _ = owner.show_settings();
                    }
                    "fish-quit" => {
                        owner.begin_quit();
                        owner.0.app.exit(0);
                    }
                    _ => (),
                }
            })
            .on_tray_icon_event(move |_, event| {
                if matches!(
                    event,
                    TrayIconEvent::Click {
                        button: MouseButton::Left,
                        button_state: MouseButtonState::Up,
                        ..
                    }
                ) {
                    if let Some(inner) = click.upgrade() {
                        let _ = DesktopWindows(inner).show_chat();
                    }
                }
            })
            .build(&self.0.app)?;
        *self.0.tray.lock().unwrap() = Some(tray);
        Ok(())
    }
    fn queue_restore(&self) {
        self.queue_update(UPDATE_RESTORE);
    }
    fn queue_update(&self, flags: u32) {
        self.0.pending_updates.fetch_or(flags, Ordering::AcqRel);
        if self.0.restore_queued.swap(true, Ordering::AcqRel) {
            return;
        }
        // Cached HWND: never synchronously query Tauri while it dispatches events.
        let result = unsafe {
            PostMessageW(
                Some(HWND(self.0.pet_hwnd as *mut std::ffi::c_void)),
                RESTORE_MESSAGE,
                WPARAM(0),
                LPARAM(0),
            )
        };
        if result.is_err() {
            self.0.restore_queued.store(false, Ordering::Release);
        }
    }
    fn process_updates(&self) {
        self.0.restore_queued.store(false, Ordering::Release);
        let flags = self.0.pending_updates.swap(0, Ordering::AcqRel);
        if self.0.quitting.load(Ordering::Acquire) {
            return;
        }
        if flags & HIDE_CHAT != 0 {
            let _ = self.hide_chat();
        }
        if flags & HIDE_SETTINGS != 0 {
            let _ = self.hide_settings();
        }
        if flags & UPDATE_RESTORE != 0 {
            let _ = self.restore_windows_inner();
        } else {
            if flags & UPDATE_LAYOUT != 0 {
                let (visible, old_anchor) = {
                    let s = self.0.state.lock().unwrap();
                    (s.chat_visible, s.anchor.clone())
                };
                if visible {
                    let _ = self.position_compact(false);
                    let changed = self.0.state.lock().unwrap().anchor != old_anchor;
                    if changed {
                        self.notify();
                    }
                }
            }
            if flags & UPDATE_SHAPE != 0 {
                let _ = self.sync_pet_shape();
            }
            if flags & UPDATE_RESIZE != 0 {
                let _ = self.resize_chat();
                let _ = self.sync_pet_shape();
            }
            if flags & UPDATE_VISIBILITY != 0 {
                self.refresh_visibility();
            }
        }
    }
    fn install_native_hooks(&self) -> tauri::Result<()> {
        for window in [
            &self.0.pet,
            &self.0.compact,
            &self.0.reader,
            &self.0.settings,
        ] {
            let hwnd = native_handle(window)?;
            let hook = Box::new(NativeHook {
                owner: Arc::downgrade(&self.0),
                pet: window.label() == "pet",
            });
            let raw = Box::into_raw(hook);
            if !unsafe { SetWindowSubclass(hwnd, Some(window_proc), SUBCLASS_ID, raw as usize) }
                .as_bool()
            {
                unsafe {
                    drop(Box::from_raw(raw));
                }
                return Err(native_error());
            }
        }
        Ok(())
    }
}

/// A failed SetWindowRgn retains caller ownership; success transfers it to USER32.
fn apply_region(window: &Window, shape: Option<&[Bounds]>) -> tauri::Result<()> {
    let hwnd = native_handle(window)?;
    let Some(shape) = shape else {
        if unsafe { SetWindowRgn(hwnd, None, true) } == 0 {
            return Err(native_error());
        }
        return Ok(());
    };
    let region = unsafe { CreateRectRgn(0, 0, 0, 0) };
    if region.0.is_null() {
        return Err(native_error());
    }
    for rect in shape {
        let row = unsafe { CreateRectRgn(rect.x, rect.y, rect.right(), rect.bottom()) };
        if row.0.is_null() {
            unsafe {
                let _ = DeleteObject(HGDIOBJ(region.0));
            }
            return Err(native_error());
        }
        let result = unsafe { CombineRgn(Some(region), Some(region), Some(row), RGN_OR) };
        unsafe {
            let _ = DeleteObject(HGDIOBJ(row.0));
        }
        if result.0 == 0 {
            unsafe {
                let _ = DeleteObject(HGDIOBJ(region.0));
            }
            return Err(native_error());
        }
    }
    if unsafe { SetWindowRgn(hwnd, Some(region), true) } == 0 {
        unsafe {
            let _ = DeleteObject(HGDIOBJ(region.0));
        }
        return Err(native_error());
    }
    Ok(())
}

struct NativeHook {
    owner: Weak<Inner>,
    pet: bool,
}
unsafe extern "system" fn window_proc(
    hwnd: HWND,
    message: u32,
    wparam: WPARAM,
    lparam: LPARAM,
    id: usize,
    data: usize,
) -> LRESULT {
    if message == WM_NCDESTROY {
        let _ = RemoveWindowSubclass(hwnd, Some(window_proc), id);
        drop(Box::from_raw(data as *mut NativeHook));
        return DefSubclassProc(hwnd, message, wparam, lparam);
    }
    let (weak, is_pet) = {
        let hook = &*(data as *const NativeHook);
        (hook.owner.clone(), hook.pet)
    };
    if let Some(inner) = weak.upgrade() {
        let owner = DesktopWindows(inner);
        match message {
            WM_NCACTIVATE => {
                let transparent =
                    hwnd.0 as isize == owner.0.pet_hwnd || hwnd.0 as isize == owner.0.compact_hwnd;
                let paint = crate::window_messages::activation_lparam(
                    transparent,
                    IsIconic(hwnd).as_bool(),
                    lparam.0,
                );
                // Preserve Tao's active/focus bookkeeping and Wry's subclass chain.
                // -1 is the documented DefWindowProc no-NC-repaint argument.
                return DefSubclassProc(hwnd, message, wparam, LPARAM(paint));
            }
            WM_MOVING if is_pet && lparam.0 != 0 => {
                let rect = &mut *(lparam.0 as *mut RECT);
                let bounds = Bounds::new(
                    rect.left,
                    rect.top,
                    rect.right - rect.left,
                    rect.bottom - rect.top,
                );
                let mut cursor = POINT::default();
                let monitor_bounds = if GetCursorPos(&mut cursor).is_ok() {
                    Bounds::new(cursor.x, cursor.y, 1, 1)
                } else {
                    bounds
                };
                // Cursor monitor, not majority overlap, permits crossing a monitor
                // seam instead of clamping the pet permanently to the old display.
                if let Ok(area) = work_area(monitor_bounds) {
                    let fitted = geometry::fit_bounds(bounds, area);
                    *rect = RECT {
                        left: fitted.x,
                        top: fitted.y,
                        right: fitted.right(),
                        bottom: fitted.bottom(),
                    };
                    // WebView2 must still receive NotifyParentWindowPositionChanged
                    // from Wry's downstream WM_MOVING handler.
                    let _ = DefSubclassProc(hwnd, message, wparam, lparam);
                    return LRESULT(1);
                }
            }
            WM_DISPLAYCHANGE | WM_SETTINGCHANGE => owner.queue_restore(),
            WM_ACTIVATE => owner.queue_update(UPDATE_VISIBILITY),
            RESTORE_MESSAGE if is_pet => {
                owner.process_updates();
                return LRESULT(0);
            }
            WM_EXITSIZEMOVE if is_pet => {
                {
                    let mut s = owner.0.state.lock().unwrap();
                    s.drag_armed = false;
                    s.drag_started = false;
                }
                owner.queue_restore();
            }
            _ => (),
        }
    }
    DefSubclassProc(hwnd, message, wparam, lparam)
}
