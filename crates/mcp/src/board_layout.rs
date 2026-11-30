//! Where an agent's new elements go on a board when it does not say (ADR 043, W9): in a grid
//! inside their frame, or to the right of what is there.

/// A box on the board.
#[derive(Debug, Clone, Copy, PartialEq)]
pub(crate) struct Area {
    pub x: f64,
    pub y: f64,
    pub w: f64,
    pub h: f64,
}

impl Area {
    pub(crate) fn right(&self) -> f64 {
        self.x + self.w
    }

    pub(crate) fn bottom(&self) -> f64 {
        self.y + self.h
    }

    pub(crate) fn holds(&self, other: &Area) -> bool {
        let (x, y) = (other.x + other.w / 2.0, other.y + other.h / 2.0);
        x >= self.x && x <= self.right() && y >= self.y && y <= self.bottom()
    }

    fn meets(&self, other: &Area) -> bool {
        self.x < other.right()
            && other.x < self.right()
            && self.y < other.bottom()
            && other.y < self.bottom()
    }
}

/// Between two elements, and from a frame's border to what is in it.
const GAP: f64 = 20.0;
const MARGIN: f64 = 40.0;
/// Between what is on the board and what is put beside it.
pub(crate) const BESIDE: f64 = 100.0;
const SMALLEST_FRAME: (f64, f64) = (400.0, 300.0);

/// The box around everything.
pub(crate) fn around<'a>(boxes: impl IntoIterator<Item = &'a Area>) -> Option<Area> {
    boxes.into_iter().fold(None, |sum: Option<Area>, b| {
        let Some(s) = sum else { return Some(*b) };
        let (x, y) = (s.x.min(b.x), s.y.min(b.y));
        Some(Area {
            x,
            y,
            w: s.right().max(b.right()) - x,
            h: s.bottom().max(b.bottom()) - y,
        })
    })
}

/// The largest width and height.
fn cell(sizes: &[(f64, f64)]) -> (f64, f64) {
    sizes
        .iter()
        .fold((0.0, 0.0), |c: (f64, f64), s| (c.0.max(s.0), c.1.max(s.1)))
}

/// About as many columns as rows.
fn columns(count: usize) -> usize {
    (1..).find(|c| c * c >= count).unwrap_or(1)
}

/// A frame around these, in a grid. (Its place is the caller's.)
pub(crate) fn frame_for(sizes: &[(f64, f64)]) -> (f64, f64) {
    let (w, h) = cell(sizes);
    let columns = columns(sizes.len()).max(1);
    let rows = sizes.len().div_ceil(columns);
    #[allow(clippy::cast_precision_loss)]
    let side = |n: usize, size: f64| n as f64 * (size + GAP) - GAP + 2.0 * MARGIN;
    (
        side(columns, w).max(SMALLEST_FRAME.0),
        side(rows, h).max(SMALLEST_FRAME.1),
    )
}

/// Places in rows inside a frame, over nothing that is there. They may end below it.
pub(crate) fn inside(frame: &Area, taken: &[Area], sizes: &[(f64, f64)]) -> Vec<Area> {
    let (w, h) = cell(sizes);
    let room = frame.w - 2.0 * MARGIN;
    let mut taken = taken.to_vec();
    let mut out = Vec::with_capacity(sizes.len());
    let (mut x, mut y) = (0.0, 0.0);
    for &(own_w, own_h) in sizes {
        loop {
            if x > 0.0 && x + w > room {
                x = 0.0;
                y += h + GAP;
            }
            let place = Area {
                x: frame.x + MARGIN + x,
                y: frame.y + MARGIN + y,
                w: own_w,
                h: own_h,
            };
            x += w + GAP;
            if !taken.iter().any(|t| t.meets(&place)) {
                taken.push(place);
                out.push(place);
                break;
            }
        }
    }
    out
}

/// How high a frame must be to hold these.
pub(crate) fn height_for(frame: &Area, boxes: &[Area]) -> f64 {
    boxes
        .iter()
        .map(|b| b.bottom() + MARGIN - frame.y)
        .fold(frame.h, f64::max)
}

/// Places in a grid from a corner.
pub(crate) fn grid(x: f64, y: f64, sizes: &[(f64, f64)]) -> Vec<Area> {
    let (w, h) = cell(sizes);
    let columns = columns(sizes.len()).max(1);
    #[allow(clippy::cast_precision_loss)]
    sizes
        .iter()
        .enumerate()
        .map(|(i, &(own_w, own_h))| Area {
            x: x + (i % columns) as f64 * (w + GAP),
            y: y + (i / columns) as f64 * (h + GAP),
            w: own_w,
            h: own_h,
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    const STICKY: (f64, f64) = (200.0, 200.0);
    const FRAME: Area = Area {
        x: 100.0,
        y: 100.0,
        w: 520.0,
        h: 300.0,
    };

    fn at(boxes: &[Area]) -> Vec<(f64, f64)> {
        boxes.iter().map(|b| (b.x, b.y)).collect()
    }

    #[test]
    fn fills_a_frame_in_rows_around_what_is_there() {
        let taken = [Area {
            x: 140.0,
            y: 140.0,
            w: 200.0,
            h: 200.0,
        }];
        let placed = inside(&FRAME, &taken, &[STICKY; 3]);
        assert_eq!(
            at(&placed),
            [(360.0, 140.0), (140.0, 360.0), (360.0, 360.0)]
        );
        assert_eq!(height_for(&FRAME, &placed), 500.0);
        assert_eq!(height_for(&FRAME, &placed[..1]), 300.0, "high enough");
        // Wider than the frame: one under the other.
        let wide = inside(&FRAME, &[], &[(900.0, 50.0); 2]);
        assert_eq!(at(&wide), [(140.0, 140.0), (140.0, 210.0)]);
    }

    #[test]
    fn a_new_frame_holds_its_elements() {
        for count in 0..12 {
            let sizes = vec![STICKY; count];
            let (w, h) = frame_for(&sizes);
            let frame = Area {
                x: 0.0,
                y: 0.0,
                w,
                h,
            };
            let placed = inside(&frame, &[], &sizes);
            assert_eq!(height_for(&frame, &placed), h, "{count}");
            assert!(placed.iter().all(|b| b.right() <= w), "{count}");
        }
    }

    #[test]
    fn a_grid_is_about_square() {
        let placed = grid(10.0, 0.0, &[STICKY; 5]);
        assert_eq!(placed[2].x, 450.0);
        assert_eq!((placed[3].x, placed[3].y), (10.0, 220.0));
        assert!(grid(0.0, 0.0, &[]).is_empty());
        let all = around(&placed).unwrap();
        assert_eq!((all.w, all.h), (640.0, 420.0));
    }
}
