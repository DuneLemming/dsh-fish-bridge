//! Platform-independent validation and synthetic-testable resource bounds.
use crate::*;
use sha2::{Digest, Sha256};
use std::{
    io::{self, Write},
    sync::atomic::Ordering,
    time::{Duration, Instant},
};

pub(crate) fn hash_parts<'a>(parts: impl IntoIterator<Item = &'a [u8]>) -> String {
    let mut hash = Sha256::new();
    for part in parts {
        hash.update((part.len() as u64).to_le_bytes());
        hash.update(part);
    }
    format!("{:x}", hash.finalize())
}

/// Canonical sorting makes enumeration order irrelevant. Identity itself must not
/// be based on geometry, this ordinal, or an EnumDisplayMonitors array position.
pub(crate) fn catalog(mut monitors: Vec<Monitor>) -> Result<MonitorCatalog> {
    if monitors.len() > MAX_MONITORS {
        return Err(CaptureError::TooManyMonitors);
    }
    if monitors.is_empty() {
        return Err(CaptureError::CaptureUnavailable);
    }
    monitors.sort_by(|a, b| a.id.cmp(&b.id));
    let mut digest = Sha256::new();
    digest.update(b"fish-capture-topology-v1\0");
    let mut previous: Option<&str> = None;
    for (index, m) in monitors.iter_mut().enumerate() {
        raw_size(m.width, m.height)?;
        if m.id.len() != 64
            || !m.id.bytes().all(|c| c.is_ascii_hexdigit())
            || previous == Some(m.id.as_str())
            || !m.scale_factor.is_finite()
            || m.scale_factor <= 0.0
        {
            return Err(CaptureError::InvalidMonitor);
        }
        previous = Some(&m.id);
        m.number = index as u32 + 1;
        m.name = format!("Display {}", m.number);
        digest.update(m.id.as_bytes());
        digest.update(m.width.to_le_bytes());
        digest.update(m.height.to_le_bytes());
        digest.update(m.x.to_le_bytes());
        digest.update(m.y.to_le_bytes());
        digest.update(m.scale_factor.to_bits().to_le_bytes());
        digest.update([m.primary as u8]);
    }
    Ok(MonitorCatalog {
        topology: format!("{:x}", digest.finalize()),
        monitors,
    })
}

pub(crate) fn validate<'a>(
    request: &CaptureRequest,
    catalog: &'a MonitorCatalog,
) -> Result<(&'a Monitor, Crop)> {
    if request.topology != catalog.topology {
        return Err(CaptureError::TopologyChanged);
    }
    // Both selectors must identify the SAME monitor, never fall back to primary.
    let monitor = catalog
        .monitors
        .iter()
        .find(|m| m.id == request.monitor_id && m.number == request.screen)
        .ok_or(CaptureError::InvalidMonitor)?;
    let crop = request.crop.unwrap_or(Crop {
        x: 0,
        y: 0,
        width: monitor.width,
        height: monitor.height,
    });
    if crop.width == 0
        || crop.height == 0
        || crop
            .x
            .checked_add(crop.width)
            .is_none_or(|v| v > monitor.width)
        || crop
            .y
            .checked_add(crop.height)
            .is_none_or(|v| v > monitor.height)
    {
        return Err(CaptureError::InvalidCrop);
    }
    raw_size(monitor.width, monitor.height)?;
    Ok((monitor, crop))
}

pub(crate) fn raw_size(width: u32, height: u32) -> Result<()> {
    if width == 0
        || height == 0
        || width > 16_384
        || height > 16_384
        || u64::from(width) * u64::from(height) > MAX_RAW_PIXELS
    {
        Err(CaptureError::SizeLimit)
    } else {
        Ok(())
    }
}

pub(crate) fn output_size(width: u32, height: u32) -> Result<(u32, u32)> {
    raw_size(width, height)?;
    let edge = width.max(height);
    if edge <= MAX_OUTPUT_EDGE {
        return Ok((width, height));
    }
    Ok((
        (u64::from(width) * u64::from(MAX_OUTPUT_EDGE) / u64::from(edge)).max(1) as u32,
        (u64::from(height) * u64::from(MAX_OUTPUT_EDGE) / u64::from(edge)).max(1) as u32,
    ))
}

pub(crate) struct Budget<'a> {
    start: Instant,
    cancel: &'a AtomicBool,
}
impl<'a> Budget<'a> {
    pub(crate) fn new(cancel: &'a AtomicBool) -> Self {
        Self {
            start: Instant::now(),
            cancel,
        }
    }
    pub(crate) fn elapsed(&self) -> Duration {
        self.start.elapsed()
    }
    pub(crate) fn check(&self) -> Result<()> {
        check_budget(self.cancel, self.elapsed())
    }
    pub(crate) fn wait<T>(&self, poll: impl FnMut(Duration) -> Result<Option<T>>) -> Result<T> {
        wait_with(self.cancel, || self.elapsed(), poll)
    }
}

fn check_budget(cancel: &AtomicBool, elapsed: Duration) -> Result<()> {
    if cancel.load(Ordering::Acquire) {
        return Err(CaptureError::Cancelled);
    }
    if elapsed >= Duration::from_secs(CAPTURE_TIMEOUT_SECS) {
        return Err(CaptureError::Timeout);
    }
    Ok(())
}

/// The supplied poll must respect its bounded wait. Native uses recv_timeout or
/// nonblocking D3D11_MAP_FLAG_DO_NOT_WAIT, never GetMessage or a blocking Map.
fn wait_with<T>(
    cancel: &AtomicBool,
    mut elapsed: impl FnMut() -> Duration,
    mut poll: impl FnMut(Duration) -> Result<Option<T>>,
) -> Result<T> {
    loop {
        let used = elapsed();
        check_budget(cancel, used)?;
        let slice =
            (Duration::from_secs(CAPTURE_TIMEOUT_SECS) - used).min(Duration::from_millis(16));
        if let Some(value) = poll(slice)? {
            check_budget(cancel, elapsed())?;
            return Ok(value);
        }
    }
}

struct BoundedWriter<'a, 'b> {
    bytes: Vec<u8>,
    budget: &'a Budget<'b>,
    failure: Option<CaptureError>,
}
impl Write for BoundedWriter<'_, '_> {
    fn write(&mut self, data: &[u8]) -> io::Result<usize> {
        let result = self.budget.check().and_then(|_| {
            if data.len() > MAX_ENCODED_BYTES.saturating_sub(self.bytes.len()) {
                Err(CaptureError::SizeLimit)
            } else {
                Ok(())
            }
        });
        if let Err(error) = result {
            self.failure = Some(error);
            return Err(io::Error::other(error));
        }
        self.bytes.extend_from_slice(data);
        Ok(data.len())
    }
    fn flush(&mut self) -> io::Result<()> {
        Ok(())
    }
}

/// Convert ONLY the selected physical crop (already copied to staging by native).
/// Bilinear resampling reads mapped BGRA directly; no full-size CPU image copy.
/// The 64M pixel bound is checked before any allocation and each row checks cancel.
pub(crate) fn encode_bgra(
    data: &[u8],
    width: u32,
    height: u32,
    row_pitch: usize,
    budget: &Budget<'_>,
) -> Result<(Vec<u8>, u32, u32)> {
    let (out_w, out_h) = output_size(width, height)?;
    let min_pitch = (width as usize)
        .checked_mul(4)
        .ok_or(CaptureError::SizeLimit)?;
    let needed = row_pitch
        .checked_mul(height as usize - 1)
        .and_then(|v| v.checked_add(min_pitch))
        .ok_or(CaptureError::SizeLimit)?;
    if row_pitch < min_pitch || data.len() < needed {
        return Err(CaptureError::SizeLimit);
    }
    budget.check()?;
    let mut rgb = vec![0u8; out_w as usize * out_h as usize * 3];
    for y in 0..out_h as usize {
        budget.check()?;
        let sy = ((y as f64 + 0.5) * height as f64 / out_h as f64 - 0.5).max(0.0);
        let y0 = (sy as usize).min(height as usize - 1);
        let y1 = (y0 + 1).min(height as usize - 1);
        let fy = sy - y0 as f64;
        for x in 0..out_w as usize {
            let sx = ((x as f64 + 0.5) * width as f64 / out_w as f64 - 0.5).max(0.0);
            let x0 = (sx as usize).min(width as usize - 1);
            let x1 = (x0 + 1).min(width as usize - 1);
            let fx = sx - x0 as f64;
            for channel in 0..3 {
                let c = 2 - channel; // BGRA -> RGB; don't expose undefined alpha.
                let top = data[y0 * row_pitch + x0 * 4 + c] as f64 * (1.0 - fx)
                    + data[y0 * row_pitch + x1 * 4 + c] as f64 * fx;
                let bottom = data[y1 * row_pitch + x0 * 4 + c] as f64 * (1.0 - fx)
                    + data[y1 * row_pitch + x1 * 4 + c] as f64 * fx;
                rgb[(y * out_w as usize + x) * 3 + channel] =
                    (top * (1.0 - fy) + bottom * fy).round() as u8;
            }
        }
    }
    let mut writer = BoundedWriter {
        bytes: Vec::new(),
        budget,
        failure: None,
    };
    let result = image::codecs::jpeg::JpegEncoder::new_with_quality(&mut writer, 85).encode(
        &rgb,
        out_w,
        out_h,
        image::ExtendedColorType::Rgb8,
    );
    if result.is_err() {
        return Err(writer.failure.unwrap_or(CaptureError::EncodingFailed));
    }
    budget.check()?;
    Ok((writer.bytes, out_w, out_h))
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::cell::Cell;
    fn monitor(seed: &str, x: i32) -> Monitor {
        Monitor {
            number: 99,
            id: hash_parts([seed.as_bytes()]),
            name: "never returned".into(),
            width: 1920,
            height: 1080,
            x,
            y: 0,
            scale_factor: 1.5,
            primary: x == 0,
        }
    }
    fn request(c: &MonitorCatalog) -> CaptureRequest {
        CaptureRequest {
            topology: c.topology.clone(),
            monitor_id: c.monitors[0].id.clone(),
            screen: 1,
            crop: None,
        }
    }
    #[test]
    fn enumeration_reorder_preserves_topology_and_numbering() {
        let a = catalog(vec![monitor("a", -1920), monitor("b", 0)]).unwrap();
        let b = catalog(vec![monitor("b", 0), monitor("a", -1920)]).unwrap();
        assert_eq!(a, b);
        assert_eq!(a.topology.len(), 64);
        assert!(a.monitors.iter().all(|m| m.name.starts_with("Display ")));
    }
    #[test]
    fn physical_geometry_and_identity_change_topology() {
        let a = catalog(vec![monitor("a", 0)]).unwrap();
        for m in [monitor("b", 0), monitor("a", -1)] {
            assert_ne!(a.topology, catalog(vec![m]).unwrap().topology);
        }
        let mut m = monitor("a", 0);
        m.width = 1919;
        assert_ne!(a.topology, catalog(vec![m]).unwrap().topology);
    }
    #[test]
    fn number_and_id_must_match_same_topology() {
        let c = catalog(vec![monitor("a", 0), monitor("b", 1920)]).unwrap();
        let mut r = request(&c);
        assert!(validate(&r, &c).is_ok());
        r.screen = 2;
        assert_eq!(validate(&r, &c).unwrap_err(), CaptureError::InvalidMonitor);
        r.topology = "old".into();
        assert_eq!(validate(&r, &c).unwrap_err(), CaptureError::TopologyChanged);
    }
    #[test]
    fn strict_physical_crop_rejects_empty_overflow_and_outside() {
        let c = catalog(vec![monitor("a", -1920)]).unwrap();
        let mut r = request(&c);
        for crop in [
            Crop {
                x: 0,
                y: 0,
                width: 0,
                height: 1,
            },
            Crop {
                x: 1920,
                y: 0,
                width: 1,
                height: 1,
            },
            Crop {
                x: u32::MAX,
                y: 0,
                width: 2,
                height: 1,
            },
            Crop {
                x: 0,
                y: 1079,
                width: 1,
                height: 2,
            },
        ] {
            r.crop = Some(crop);
            assert_eq!(validate(&r, &c).unwrap_err(), CaptureError::InvalidCrop);
        }
        r.crop = Some(Crop {
            x: 1919,
            y: 1079,
            width: 1,
            height: 1,
        });
        assert!(validate(&r, &c).is_ok());
    }
    #[test]
    fn monitor_and_raw_limits() {
        assert_eq!(
            catalog((0..17).map(|i| monitor(&i.to_string(), i)).collect()).unwrap_err(),
            CaptureError::TooManyMonitors
        );
        assert_eq!(
            catalog(vec![monitor("a", 0), monitor("a", 1)]).unwrap_err(),
            CaptureError::InvalidMonitor
        );
        assert_eq!(raw_size(u32::MAX, u32::MAX), Err(CaptureError::SizeLimit));
        assert!(raw_size(8000, 8000).is_ok());
        assert!(raw_size(8001, 8000).is_err());
    }
    #[test]
    fn resize_never_upscales_and_keeps_bounds() {
        assert_eq!(output_size(3840, 2160).unwrap(), (2560, 1440));
        assert_eq!(output_size(1080, 3840).unwrap(), (720, 2560));
        assert_eq!(output_size(1, 8000).unwrap(), (1, 2560));
        assert_eq!(output_size(600, 400).unwrap(), (600, 400));
    }
    #[test]
    fn timeout_mock_exits_without_frame() {
        let cancel = AtomicBool::new(false);
        let clock = Cell::new(Duration::ZERO);
        let polls = Cell::new(0);
        let result: Result<()> = wait_with(
            &cancel,
            || clock.get(),
            |slice| {
                assert!(slice <= Duration::from_millis(16));
                clock.set(clock.get() + slice);
                polls.set(polls.get() + 1);
                Ok(None)
            },
        );
        assert_eq!(result, Err(CaptureError::Timeout));
        assert_eq!(polls.get(), 500);
    }
    #[test]
    fn cancellation_mock_drops_late_frame() {
        let cancel = AtomicBool::new(false);
        let result = wait_with(
            &cancel,
            || Duration::ZERO,
            |_| {
                cancel.store(true, Ordering::Release);
                Ok(Some(42))
            },
        );
        assert_eq!(result, Err(CaptureError::Cancelled));
        let result: Result<()> = wait_with(&cancel, || Duration::ZERO, |_| panic!("must not poll"));
        assert_eq!(result, Err(CaptureError::Cancelled));
    }
    #[test]
    fn timeout_mock_drops_late_frame() {
        let cancel = AtomicBool::new(false);
        let clock = Cell::new(Duration::ZERO);
        let result = wait_with(
            &cancel,
            || clock.get(),
            |_| {
                clock.set(Duration::from_secs(8));
                Ok(Some(42))
            },
        );
        assert_eq!(result, Err(CaptureError::Timeout));
    }
    #[test]
    fn late_poll_result_releases_owned_resource() {
        struct Resource<'a>(&'a Cell<bool>);
        impl Drop for Resource<'_> {
            fn drop(&mut self) {
                self.0.set(true);
            }
        }
        let cancel = AtomicBool::new(false);
        let dropped = Cell::new(false);
        let result = wait_with(
            &cancel,
            || Duration::ZERO,
            |_| {
                cancel.store(true, Ordering::Release);
                Ok(Some(Resource(&dropped)))
            },
        );
        assert!(matches!(result, Err(CaptureError::Cancelled)));
        assert!(dropped.get());
    }
    #[test]
    fn first_frame_only_and_acquisition_errors_are_not_retried() {
        let cancel = AtomicBool::new(false);
        let polls = Cell::new(0);
        let result = wait_with(
            &cancel,
            || Duration::ZERO,
            |_| {
                polls.set(polls.get() + 1);
                Ok(Some(7))
            },
        );
        assert_eq!(result, Ok(7));
        assert_eq!(polls.get(), 1);
        let result: Result<()> = wait_with(
            &cancel,
            || Duration::ZERO,
            |_| {
                polls.set(polls.get() + 1);
                Err(CaptureError::DeviceLost)
            },
        );
        assert_eq!(result, Err(CaptureError::DeviceLost));
        assert_eq!(polls.get(), 2);
    }
    #[test]
    fn budget_wait_returns_first_value() {
        let cancel = AtomicBool::new(false);
        let budget = Budget::new(&cancel);
        assert_eq!(budget.wait(|_| Ok(Some(7))).unwrap(), 7);
    }
    #[test]
    fn synthetic_bgra_encoding_and_stride() {
        let cancel = AtomicBool::new(false);
        let budget = Budget::new(&cancel);
        let (bytes, w, h) = encode_bgra(
            &[0, 0, 255, 255, 9, 9, 9, 9, 0, 0, 255, 255],
            1,
            2,
            8,
            &budget,
        )
        .unwrap();
        assert_eq!((w, h), (1, 2));
        assert!(bytes.len() <= MAX_ENCODED_BYTES);
        let decoded = image::load_from_memory(&bytes).unwrap().to_rgb8();
        assert!(decoded.get_pixel(0, 0)[0] > 240);
        assert!(decoded.get_pixel(0, 0)[2] < 15);
        assert_eq!(
            encode_bgra(&[0; 4], 2, 2, 8, &budget).unwrap_err(),
            CaptureError::SizeLimit
        );
    }
    #[test]
    fn synthetic_encoder_downscales_long_edge() {
        let cancel = AtomicBool::new(false);
        let budget = Budget::new(&cancel);
        let pixels = vec![127; 3840 * 8];
        let (data, w, h) = encode_bgra(&pixels, 3840, 2, 3840 * 4, &budget).unwrap();
        assert_eq!((w, h), (2560, 1));
        let decoded = image::load_from_memory(&data).unwrap();
        assert_eq!((decoded.width(), decoded.height()), (2560, 1));
    }
    #[test]
    fn bounded_writer_and_encoding_cancel() {
        let cancel = AtomicBool::new(false);
        let budget = Budget::new(&cancel);
        let mut writer = BoundedWriter {
            bytes: vec![0; MAX_ENCODED_BYTES],
            budget: &budget,
            failure: None,
        };
        assert!(writer.write_all(&[1]).is_err());
        assert_eq!(writer.failure, Some(CaptureError::SizeLimit));
        cancel.store(true, Ordering::Release);
        assert_eq!(
            encode_bgra(&[0; 4], 1, 1, 4, &budget).unwrap_err(),
            CaptureError::Cancelled
        );
    }
    #[test]
    fn frame_debug_redacts_pixel_bytes() {
        let frame = CaptureFrame {
            data: vec![12, 34, 56],
            media_type: "image/jpeg".into(),
            width: 1,
            height: 1,
            original_width: 1,
            original_height: 1,
            crop: Crop {
                x: 0,
                y: 0,
                width: 1,
                height: 1,
            },
            captured_at: 0,
        };
        let debug = format!("{frame:?}");
        assert!(debug.contains("data_bytes: 3"));
        assert!(!debug.contains("[12, 34, 56]"));
    }
    #[test]
    fn serialized_requests_reject_unknown_and_negative_crop() {
        assert!(serde_json::from_str::<Crop>(r#"{"x":-1,"y":0,"width":1,"height":1}"#).is_err());
        assert!(serde_json::from_str::<Crop>(
            r#"{"x":0,"y":0,"width":1,"height":1,"path":"secret"}"#
        )
        .is_err());
    }
}
