//! The points of a stroke, and of a connector with a free end (docs/whiteboard-plan.md,
//! section 5.4): normalized to the element's box in 1/4096 steps, with an optional 8-bit
//! pressure, delta-encoded as zig-zag varints and base64. Moving, resizing or rotating the
//! element never rewrites them. Shared vectors with the TS codec:
//! `test-vectors/board-points.json`.

use crate::error::{Error, Result};

/// Steps along each side of the element's box.
pub(crate) const STEPS: i64 = 4096;

const PLAIN: u8 = 1;
const PRESSURE: u8 = 2;
const ALPHABET: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";

/// A point in steps of the box.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) struct Point {
    pub x: i64,
    pub y: i64,
    pub pressure: Option<u8>,
}

impl Point {
    pub(crate) fn plain(x: i64, y: i64) -> Self {
        Self {
            x,
            y,
            pressure: None,
        }
    }
}

/// Encodes points; pressure is kept when the first point has it.
pub(crate) fn encode(points: &[Point]) -> String {
    let pressure = points.first().is_some_and(|p| p.pressure.is_some());
    let mut bytes = vec![if pressure { PRESSURE } else { PLAIN }];
    let (mut x, mut y) = (0, 0);
    for p in points {
        varint(&mut bytes, p.x - x);
        varint(&mut bytes, p.y - y);
        if pressure {
            bytes.push(p.pressure.unwrap_or(u8::MAX));
        }
        (x, y) = (p.x, p.y);
    }
    to_base64(&bytes)
}

/// Decodes and checks points: at least one, all inside the box.
pub(crate) fn decode(text: &str) -> Result<Vec<Point>> {
    parse(text).ok_or_else(|| Error::invalid("the points are not valid"))
}

fn parse(text: &str) -> Option<Vec<Point>> {
    let bytes = from_base64(text)?;
    let (&format, mut rest) = bytes.split_first()?;
    if format != PLAIN && format != PRESSURE {
        return None;
    }
    let (mut x, mut y) = (0_i64, 0_i64);
    let mut out = Vec::new();
    while !rest.is_empty() {
        x += take_varint(&mut rest)?;
        y += take_varint(&mut rest)?;
        if !(0..=STEPS).contains(&x) || !(0..=STEPS).contains(&y) {
            return None;
        }
        let pressure = if format == PRESSURE {
            let (&p, tail) = rest.split_first()?;
            rest = tail;
            Some(p)
        } else {
            None
        };
        out.push(Point { x, y, pressure });
    }
    (!out.is_empty()).then_some(out)
}

fn varint(out: &mut Vec<u8>, value: i64) {
    let mut n = u64::from_ne_bytes(((value << 1) ^ (value >> 63)).to_ne_bytes());
    while n >= 0x80 {
        out.push((n & 0x7f) as u8 | 0x80);
        n >>= 7;
    }
    out.push(n as u8);
}

/// A varint of at most 3 bytes: deltas stay within the box.
fn take_varint(rest: &mut &[u8]) -> Option<i64> {
    let mut n = 0_i64;
    for shift in [0, 7, 14] {
        let (&byte, tail) = rest.split_first()?;
        *rest = tail;
        n |= i64::from(byte & 0x7f) << shift;
        if byte & 0x80 == 0 {
            return Some((n >> 1) ^ -(n & 1));
        }
    }
    None
}

fn to_base64(bytes: &[u8]) -> String {
    let mut out = String::with_capacity(bytes.len().div_ceil(3) * 4);
    for chunk in bytes.chunks(3) {
        let byte = |i: usize| u32::from(chunk.get(i).copied().unwrap_or(0));
        let n = byte(0) << 16 | byte(1) << 8 | byte(2);
        for i in 0..4 {
            if i <= chunk.len() {
                out.push(char::from(ALPHABET[(n >> (18 - 6 * i) & 63) as usize]));
            } else {
                out.push('=');
            }
        }
    }
    out
}

/// Standard base64 with its padding.
fn from_base64(text: &str) -> Option<Vec<u8>> {
    let bytes = text.as_bytes();
    if bytes.is_empty() || !bytes.len().is_multiple_of(4) {
        return None;
    }
    let padding = bytes.iter().rev().take_while(|b| **b == b'=').count();
    if padding > 2 {
        return None;
    }
    let mut out = Vec::with_capacity(bytes.len() / 4 * 3);
    for chunk in bytes[..bytes.len() - padding].chunks(4) {
        let mut n = 0_u32;
        for i in 0..4 {
            n = n << 6 | chunk.get(i).map_or(Some(0), |&b| sextet(b))?;
        }
        let triple = [(n >> 16) as u8, (n >> 8) as u8, n as u8];
        out.extend_from_slice(&triple[..chunk.len() - 1]);
    }
    Some(out)
}

fn sextet(byte: u8) -> Option<u32> {
    Some(u32::from(match byte {
        b'A'..=b'Z' => byte - b'A',
        b'a'..=b'z' => byte - b'a' + 26,
        b'0'..=b'9' => byte - b'0' + 52,
        b'+' => 62,
        b'/' => 63,
        _ => return None,
    }))
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::Value;

    #[test]
    fn shared_vectors() {
        let file: Value =
            serde_json::from_str(include_str!("../../test-vectors/board-points.json")).unwrap();
        for case in file["cases"].as_array().unwrap() {
            let points: Vec<Point> = case["points"]
                .as_array()
                .unwrap()
                .iter()
                .map(|p| Point {
                    x: p[0].as_i64().unwrap(),
                    y: p[1].as_i64().unwrap(),
                    pressure: p.get(2).map(|v| v.as_u64().unwrap() as u8),
                })
                .collect();
            let encoded = case["encoded"].as_str().unwrap();
            assert_eq!(encode(&points), encoded, "{points:?}");
            assert_eq!(decode(encoded).unwrap(), points, "{encoded}");
        }
        for bad in file["invalid"].as_array().unwrap() {
            let bad = bad.as_str().unwrap();
            assert!(decode(bad).is_err(), "'{bad}' decoded");
        }
    }

    #[test]
    fn long_strokes_round_trip() {
        let points: Vec<Point> = (0..4000_i64)
            .map(|i| Point {
                x: (i * 37) % (STEPS + 1),
                y: (i * 91) % (STEPS + 1),
                pressure: Some((i % 256) as u8),
            })
            .collect();
        let encoded = encode(&points);
        assert!(encoded.len() <= super::super::MAX_POINTS_BYTES);
        assert_eq!(decode(&encoded).unwrap(), points);
    }
}
