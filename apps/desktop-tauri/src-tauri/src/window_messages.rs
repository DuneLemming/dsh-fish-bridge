//! Pure Win32 message parameter policies, executable in platform-free tests.

/// WM_NCLBUTTONDOWN takes signed 16-bit screen coordinates in the value itself,
/// not a pointer to a POINTS on a stack which has already returned.
pub fn caption_coordinates(x: i32, y: i32) -> isize {
    let packed = (x as i16 as u16 as u32) | ((y as i16 as u16 as u32) << 16);
    packed as isize
}

/// Keep the full subclass activation chain; only suppress system NC repaint for
/// our two transparent, undecorated top-level windows while not minimized.
pub fn activation_lparam(transparent: bool, minimized: bool, original: isize) -> isize {
    if transparent && !minimized {
        -1
    } else {
        original
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn caption_parameter_round_trips_negative_and_positive_monitor_coordinates() {
        for (x, y) in [
            (0, 0),
            (300, 200),
            (-1920, 100),
            (-100, -600),
            (32767, -32768),
        ] {
            let value = caption_coordinates(x, y) as u32;
            assert_eq!(value as u16 as i16 as i32, x);
            assert_eq!((value >> 16) as u16 as i16 as i32, y);
        }
    }
    #[test]
    fn transparent_activation_suppresses_repaint_not_activation() {
        assert_eq!(activation_lparam(true, false, 123), -1);
        assert_eq!(activation_lparam(true, true, 123), 123);
        assert_eq!(activation_lparam(false, false, 456), 456);
        assert_eq!(activation_lparam(false, true, 0), 0);
    }
}
