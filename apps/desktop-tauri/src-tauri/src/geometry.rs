//! Pure desktop geometry. Every rectangle uses physical desktop/window pixels;
//! only the design constants are scaled from CSS pixels.

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct Bounds {
    pub x: i32,
    pub y: i32,
    pub width: i32,
    pub height: i32,
}

impl Bounds {
    pub fn new(x: i32, y: i32, width: i32, height: i32) -> Self {
        Self {
            x,
            y,
            width,
            height,
        }
    }
    pub fn right(self) -> i32 {
        self.x.saturating_add(self.width)
    }
    pub fn bottom(self) -> i32 {
        self.y.saturating_add(self.height)
    }
}

pub fn pixels(value: f64, scale: f64) -> i32 {
    (value * scale).round() as i32
}

pub fn fit_bounds(bounds: Bounds, area: Bounds) -> Bounds {
    let width = bounds.width.max(1).min(area.width.max(1));
    let height = bounds.height.max(1).min(area.height.max(1));
    // A transient invalid work area must not panic inside a Win32 callback.
    let max_x = area.right().saturating_sub(width).max(area.x);
    let max_y = area.bottom().saturating_sub(height).max(area.y);
    Bounds::new(
        bounds.x.clamp(area.x, max_x),
        bounds.y.clamp(area.y, max_y),
        width,
        height,
    )
}

pub fn place_chat(pet: Bounds, area: Bounds, scale: f64) -> (Bounds, &'static str) {
    let width = pixels(384., scale).min(area.width);
    let height = pixels(500., scale).min(area.height);
    let left = pet.x - width + pixels(52., scale);
    let right = pet.right() - pixels(52., scale);
    let above = pet.y + pixels(48., scale) - height;
    let below = pet.bottom() - pixels(32., scale);
    let use_left = left >= area.x;
    let use_upper = above >= area.y;
    let desired = Bounds::new(
        if use_left { left } else { right },
        if use_upper { above } else { below },
        width,
        height,
    );
    let bounds = fit_bounds(desired, area);
    let anchor = if desired != bounds {
        "side"
    } else {
        match (use_upper, use_left) {
            (true, true) => "upper-left",
            (true, false) => "upper-right",
            (false, true) => "lower-left",
            (false, false) => "lower-right",
        }
    };
    (bounds, anchor)
}

pub fn place_reader(pet: Bounds, area: Bounds, scale: f64) -> Bounds {
    fit_bounds(
        Bounds::new(
            pet.x + pet.width / 2 - pixels(380., scale),
            pet.y + pet.height / 2 - pixels(410., scale),
            pixels(760., scale),
            pixels(820., scale),
        ),
        area,
    )
}

/// Rounded panel plus the existing tail's hit rectangle. Adjacent equal rows
/// are combined before creating GDI regions, preserving exact occupied pixels.
pub fn chat_shape(width: i32, height: i32, anchor: &str, scale: f64) -> Vec<Bounds> {
    let below = anchor.starts_with("lower");
    let top = pixels(if below { 24. } else { 12. }, scale);
    let bottom = height - pixels(if below { 12. } else { 24. }, scale);
    let radius = 19. * scale;
    let margin = pixels(12., scale);
    let mut rows = Vec::new();
    for y in top..bottom {
        let distance = if (y as f64) < top as f64 + radius {
            top as f64 + radius - y as f64 - 0.5
        } else if y as f64 >= bottom as f64 - radius {
            y as f64 + 0.5 - (bottom as f64 - radius)
        } else {
            0.
        };
        let inset = if distance == 0. {
            0
        } else {
            (radius - (radius * radius - distance * distance).max(0.).sqrt()).floor() as i32
        };
        let row_width = width - 2 * (margin + inset);
        if row_width > 0 {
            push_row(&mut rows, Bounds::new(margin + inset, y, row_width, 1));
        }
    }
    if anchor != "side" {
        rows.push(Bounds::new(
            if anchor.ends_with("left") {
                width - pixels(49., scale)
            } else {
                pixels(25., scale)
            },
            if anchor.starts_with("upper") {
                bottom - pixels(1., scale)
            } else {
                top - pixels(17., scale)
            },
            pixels(24., scale),
            pixels(19., scale),
        ));
    }
    // Small work areas and transient zero-sized viewports must never produce
    // negative/outside regions, including the decorative tail.
    rows.into_iter()
        .filter_map(|rect| {
            let left = rect.x.max(0);
            let top = rect.y.max(0);
            let right = rect.right().min(width);
            let bottom = rect.bottom().min(height);
            (right > left && bottom > top)
                .then(|| Bounds::new(left, top, right - left, bottom - top))
        })
        .collect()
}

fn push_row(rows: &mut Vec<Bounds>, row: Bounds) {
    if let Some(previous) = rows.last_mut() {
        if previous.x == row.x && previous.width == row.width && previous.bottom() == row.y {
            previous.height += row.height;
            return;
        }
    }
    rows.push(row);
}

/// Subtract the compact panel from the pet. Empty means fully occluded, not
/// reset-to-rectangle; the caller hides the pet in that case.
pub fn pet_shape(pet: Bounds, chat: Bounds, shape: &[Bounds]) -> Vec<Bounds> {
    let mut rows = Vec::new();
    for y in 0..pet.height {
        let screen_y = pet.y + y;
        let mut spans: Vec<(i32, i32)> = shape
            .iter()
            .filter(|r| screen_y >= chat.y + r.y && screen_y < chat.y + r.bottom())
            .map(|r| {
                (
                    (chat.x + r.x - pet.x).max(0),
                    (chat.x + r.right() - pet.x).min(pet.width),
                )
            })
            .filter(|(left, right)| left < right)
            .collect();
        spans.sort_unstable();
        let mut x = 0;
        for (left, right) in spans {
            if left > x {
                push_row(&mut rows, Bounds::new(x, y, left - x, 1));
            }
            x = x.max(right);
        }
        if x < pet.width {
            push_row(&mut rows, Bounds::new(x, y, pet.width - x, 1));
        }
    }
    rows
}

#[cfg(test)]
mod tests {
    use super::*;
    fn contains(shape: &[Bounds], x: i32, y: i32) -> bool {
        shape
            .iter()
            .any(|r| x >= r.x && x < r.right() && y >= r.y && y < r.bottom())
    }
    #[test]
    fn placement_matches_electron_at_one_hundred_percent() {
        let area = Bounds::new(0, 0, 1920, 1040);
        let (chat, anchor) = place_chat(Bounds::new(1764, 854, 136, 166), area, 1.);
        assert_eq!(chat, Bounds::new(1432, 402, 384, 500));
        assert_eq!(anchor, "upper-left");
        assert_eq!(
            place_chat(Bounds::new(0, 0, 136, 166), area, 1.).1,
            "lower-right"
        );
    }
    #[test]
    fn all_dpi_positions_fit_negative_origin_monitor() {
        let area = Bounds::new(-1920, -300, 1920, 1040);
        for scale in [1., 1.25, 1.5, 2.] {
            for (x, y) in [(-1920, -300), (-1800, 600), (-100, 0)] {
                let pet = fit_bounds(
                    Bounds::new(x, y, pixels(136., scale), pixels(166., scale)),
                    area,
                );
                for bounds in [
                    place_chat(pet, area, scale).0,
                    place_reader(pet, area, scale),
                ] {
                    assert!(bounds.x >= area.x && bounds.y >= area.y);
                    assert!(bounds.right() <= area.right() && bounds.bottom() <= area.bottom());
                }
            }
        }
    }
    #[test]
    fn clipped_panel_loses_misleading_tail() {
        let (_, anchor) = place_chat(
            Bounds::new(100, 100, 136, 166),
            Bounds::new(0, 0, 300, 300),
            1.,
        );
        assert_eq!(anchor, "side");
    }
    #[test]
    fn region_preserves_margin_and_tail() {
        let shape = chat_shape(384, 500, "upper-left", 1.);
        assert!(!contains(&shape, 0, 0));
        assert!(contains(&shape, 192, 12));
        assert!(contains(&shape, 340, 490));
        assert!(!contains(&chat_shape(384, 500, "side", 1.), 340, 490));
        assert!(shape.len() < 50);
    }
    #[test]
    fn subtracts_exact_physical_coverage_and_keeps_uncovered_pixels() {
        let pet = Bounds::new(-40, 60, 136, 166);
        let chat = Bounds::new(-80, 0, 384, 500);
        let cover = chat_shape(384, 500, "upper-left", 1.);
        let visible = pet_shape(pet, chat, &cover);
        for y in 0..pet.height {
            for x in 0..pet.width {
                assert_eq!(
                    contains(&visible, x, y),
                    !contains(&cover, pet.x + x - chat.x, pet.y + y - chat.y)
                );
            }
        }
        assert!(visible.is_empty());
        assert_eq!(
            pet_shape(pet, Bounds::new(500, 500, 384, 500), &cover),
            vec![Bounds::new(0, 0, 136, 166)]
        );
    }
    #[test]
    fn tiny_work_areas_and_viewports_are_bounded_without_panics() {
        assert_eq!(
            fit_bounds(Bounds::new(-10, 10, 136, 166), Bounds::new(0, 0, 0, 0)),
            Bounds::new(0, 0, 1, 1)
        );
        for (width, height) in [(0, 0), (1, 1), (20, 20), (50, 30)] {
            for anchor in ["side", "upper-left", "lower-right"] {
                for rect in chat_shape(width, height, anchor, 2.) {
                    assert!(
                        rect.x >= 0
                            && rect.y >= 0
                            && rect.right() <= width
                            && rect.bottom() <= height
                    );
                }
            }
        }
    }
    #[test]
    fn fractional_scale_shapes_stay_in_client_bounds() {
        for scale in [1., 1.25, 1.5, 2.] {
            let w = pixels(384., scale);
            let h = pixels(500., scale);
            for anchor in [
                "side",
                "upper-left",
                "upper-right",
                "lower-left",
                "lower-right",
            ] {
                for rect in chat_shape(w, h, anchor, scale) {
                    assert!(rect.x >= 0 && rect.y >= 0 && rect.right() <= w && rect.bottom() <= h);
                }
            }
        }
    }
}
