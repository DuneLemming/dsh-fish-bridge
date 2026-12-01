use base64::{engine::general_purpose::STANDARD, Engine};
use std::io::Cursor;

/// Preview is optional, bounded and generated from decoded pixels. Never pass
/// an arbitrary file's source bytes into the renderer as an image data URL.
pub fn make(data: &[u8]) -> Option<String> {
    let mut reader = image::ImageReader::new(Cursor::new(data))
        .with_guessed_format()
        .ok()?;
    if !matches!(
        reader.format(),
        Some(
            image::ImageFormat::Png
                | image::ImageFormat::Jpeg
                | image::ImageFormat::Gif
                | image::ImageFormat::WebP
        )
    ) {
        return None;
    }
    let mut limits = image::Limits::default();
    limits.max_image_width = Some(8192);
    limits.max_image_height = Some(8192);
    limits.max_alloc = Some(64 * 1024 * 1024);
    reader.limits(limits);
    let small = reader.decode().ok()?.thumbnail(112, 84);
    let mut output = Cursor::new(Vec::new());
    small.write_to(&mut output, image::ImageFormat::Png).ok()?;
    Some(format!(
        "data:image/png;base64,{}",
        STANDARD.encode(output.into_inner())
    ))
}

#[cfg(test)]
mod tests {
    #[test]
    fn rejects_non_image_and_bounds_preview() {
        assert!(super::make(b"<svg onload='evil()'></svg>").is_none());
        let source = image::DynamicImage::new_rgba8(300, 200);
        let mut bytes = std::io::Cursor::new(Vec::new());
        source
            .write_to(&mut bytes, image::ImageFormat::Png)
            .unwrap();
        let preview = super::make(bytes.get_ref()).unwrap();
        assert!(preview.starts_with("data:image/png;base64,"));
        assert!(preview.len() < 10000);
    }
}
