//! Connector geometry the core needs: when the element at one end goes away, that end
//! becomes a free point where it last was, and the connector stays.

use serde_json::{Value, json};

use super::commands::round_coordinate;
use super::model::{Anchor, BoardElement, ElementKind};
use super::points::{self, Point, STEPS};
use super::query;
use crate::error::Result;
use crate::ops::{Batch, Change, Entity, OpKind};

/// Where an anchor of an element's (possibly rotated) box is.
fn anchor_point(e: &BoardElement, anchor: Anchor) -> (f64, f64) {
    let (dx, dy) = match anchor {
        Anchor::Top => (0.0, -e.h / 2.0),
        Anchor::Right => (e.w / 2.0, 0.0),
        Anchor::Bottom => (0.0, e.h / 2.0),
        Anchor::Left => (-e.w / 2.0, 0.0),
        Anchor::Center => (0.0, 0.0),
    };
    let (sin, cos) = e.rotation.sin_cos();
    (
        e.x + e.w / 2.0 + dx * cos - dy * sin,
        e.y + e.h / 2.0 + dx * sin + dy * cos,
    )
}

/// Where a connector's end is: at its element's anchor (a deleted element keeps its last
/// place), else at its free point, else (a merged state without points) at a corner of the
/// connector's box.
fn end_point(
    b: &Batch<'_, '_>,
    connector: &BoardElement,
    free: &[Point],
    start: bool,
) -> Result<(f64, f64)> {
    let (id, anchor) = if start {
        (&connector.from_id, connector.from_anchor)
    } else {
        (&connector.to_id, connector.to_anchor)
    };
    if let Some(id) = id
        && let Some(e) = query::find_element(b.tx, id)?
    {
        return Ok(anchor_point(&e, anchor.unwrap_or(Anchor::Center)));
    }
    let at = |steps: i64, origin: f64, size: f64| origin + steps as f64 / STEPS as f64 * size;
    let corner = if start {
        Point::plain(0, 0)
    } else {
        Point::plain(STEPS, STEPS)
    };
    let p = free.get(usize::from(!start)).copied().unwrap_or(corner);
    Ok((
        at(p.x, connector.x, connector.w),
        at(p.y, connector.y, connector.h),
    ))
}

/// A point on an element: a place in its (possibly rotated) box, as parts of its sides from
/// its left and top, its top right corner by default. On a connector: half way between its ends.
pub(super) fn place_on(
    b: &Batch<'_, '_>,
    e: &BoardElement,
    part: Option<(f64, f64)>,
) -> Result<(f64, f64)> {
    if e.kind == ElementKind::Connector {
        let free = free_points(e);
        let (ax, ay) = end_point(b, e, &free, true)?;
        let (bx, by) = end_point(b, e, &free, false)?;
        return Ok(((ax + bx) / 2.0, (ay + by) / 2.0));
    }
    let (px, py) = part.unwrap_or((1.0, 0.0));
    let (dx, dy) = ((px - 0.5) * e.w, (py - 0.5) * e.h);
    let (sin, cos) = e.rotation.sin_cos();
    Ok((
        e.x + e.w / 2.0 + dx * cos - dy * sin,
        e.y + e.h / 2.0 + dx * sin + dy * cos,
    ))
}

fn free_points(connector: &BoardElement) -> Vec<Point> {
    connector
        .points
        .as_deref()
        .and_then(|p| points::decode(p).ok())
        .unwrap_or_default()
}

/// Frees the ends of `connector` named by `from` and `to`, at their last positions.
pub(super) fn detach(
    b: &mut Batch<'_, '_>,
    connector: &BoardElement,
    from: bool,
    to: bool,
) -> Result<()> {
    let free = free_points(connector);
    let (ax, ay) = end_point(b, connector, &free, true)?;
    let (bx, by) = end_point(b, connector, &free, false)?;
    let [ax, ay, bx, by] = [ax, ay, bx, by].map(round_coordinate);
    let step = |value: f64, other: f64| if value > other { STEPS } else { 0 };
    let encoded = points::encode(&[
        Point::plain(step(ax, bx), step(ay, by)),
        Point::plain(step(bx, ax), step(by, ay)),
    ]);
    let mut patch = json!({
        "x": ax.min(bx),
        "y": ay.min(by),
        "w": round_coordinate((ax - bx).abs()),
        "h": round_coordinate((ay - by).abs()),
        "points": encoded,
        "updated_at": b.now,
    });
    if from {
        patch["from_id"] = Value::Null;
        patch["from_anchor"] = Value::Null;
    }
    if to {
        patch["to_id"] = Value::Null;
        patch["to_anchor"] = Value::Null;
    }
    b.apply(Change::new(
        Entity::BoardElement,
        &connector.id,
        OpKind::Update,
        patch,
    ))
}
