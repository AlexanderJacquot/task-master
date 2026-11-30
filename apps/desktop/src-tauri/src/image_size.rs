//! The size of an image as it is shown, read from its header (PNG, JPEG, GIF, WebP): a board
//! needs it to place an image dropped or picked as a file (ADR 043).

use std::io::Read;
use std::path::Path;

/// Enough for the headers, and for a JPEG's metadata before its size.
const HEADER_BYTES: u64 = 512 * 1024;

pub(crate) fn of_file(path: &Path) -> Option<(u32, u32)> {
    let mut header = Vec::new();
    std::fs::File::open(path)
        .ok()?
        .take(HEADER_BYTES)
        .read_to_end(&mut header)
        .ok()?;
    of_bytes(&header)
}

/// Width and height, or `None` when the format is not known or the header is cut short.
pub(crate) fn of_bytes(bytes: &[u8]) -> Option<(u32, u32)> {
    let (w, h) = if bytes.starts_with(b"\x89PNG\r\n\x1a\n") {
        (be32(bytes, 16)?, be32(bytes, 20)?)
    } else if bytes.starts_with(b"GIF8") {
        (le16(bytes, 6)?, le16(bytes, 8)?)
    } else if bytes.starts_with(b"RIFF") && bytes.get(8..12)? == b"WEBP" {
        webp(bytes)?
    } else if bytes.starts_with(&[0xff, 0xd8]) {
        jpeg(bytes)?
    } else {
        return None;
    };
    (w > 0 && h > 0).then_some((w, h))
}

fn be16(bytes: &[u8], at: usize) -> Option<u32> {
    let b = bytes.get(at..at.checked_add(2)?)?;
    Some(u32::from(u16::from_be_bytes([b[0], b[1]])))
}

fn le16(bytes: &[u8], at: usize) -> Option<u32> {
    let b = bytes.get(at..at.checked_add(2)?)?;
    Some(u32::from(u16::from_le_bytes([b[0], b[1]])))
}

fn be32(bytes: &[u8], at: usize) -> Option<u32> {
    Some(be16(bytes, at)? << 16 | be16(bytes, at.checked_add(2)?)?)
}

fn le24(bytes: &[u8], at: usize) -> Option<u32> {
    Some(le16(bytes, at)? | u32::from(*bytes.get(at.checked_add(2)?)?) << 16)
}

fn webp(bytes: &[u8]) -> Option<(u32, u32)> {
    match bytes.get(12..16)? {
        b"VP8 " => Some((le16(bytes, 26)? & 0x3fff, le16(bytes, 28)? & 0x3fff)),
        b"VP8L" => {
            let bits = le16(bytes, 21)? | le16(bytes, 23)? << 16;
            Some(((bits & 0x3fff) + 1, (bits >> 14 & 0x3fff) + 1))
        }
        b"VP8X" => Some((le24(bytes, 24)? + 1, le24(bytes, 27)? + 1)),
        _ => None,
    }
}

/// The frame header's size, turned as the Exif orientation says.
fn jpeg(bytes: &[u8]) -> Option<(u32, u32)> {
    let mut at = 2;
    let mut turned = false;
    loop {
        // Markers may be padded with 0xff.
        while *bytes.get(at)? == 0xff && *bytes.get(at + 1)? == 0xff {
            at += 1;
        }
        if *bytes.get(at)? != 0xff {
            return None;
        }
        let marker = *bytes.get(at + 1)?;
        let length = be16(bytes, at + 2)? as usize;
        match marker {
            // Every start of frame, but not the tables among them (DHT, JPG, DAC).
            0xc0..=0xcf if !matches!(marker, 0xc4 | 0xc8 | 0xcc) => {
                let (h, w) = (be16(bytes, at + 5)?, be16(bytes, at + 7)?);
                return Some(if turned { (h, w) } else { (w, h) });
            }
            0xe1 => {
                let segment = bytes.get(at + 4..(at + 2).checked_add(length)?)?;
                // Orientations 5 to 8 lie on their side.
                turned = exif_orientation(segment).is_some_and(|o| (5..=8).contains(&o));
            }
            // The picture itself, with no frame header before it.
            0xda | 0xd9 => return None,
            _ => {}
        }
        at = (at + 2).checked_add(length)?;
    }
}

fn exif_orientation(segment: &[u8]) -> Option<u32> {
    let tiff = segment.strip_prefix(b"Exif\0\0")?;
    let little = match tiff.get(..2)? {
        b"II" => true,
        b"MM" => false,
        _ => return None,
    };
    let get16 = |at| {
        if little {
            le16(tiff, at)
        } else {
            be16(tiff, at)
        }
    };
    let get32 = |at: usize| {
        let (a, b) = (get16(at)?, get16(at.checked_add(2)?)?);
        Some(if little { b << 16 | a } else { a << 16 | b })
    };
    let directory = get32(4)? as usize;
    let count = get16(directory)? as usize;
    (0..count).find_map(|i| {
        let entry = directory.checked_add(2 + 12 * i)?;
        (get16(entry)? == 0x0112).then(|| get16(entry + 8))?
    })
}

#[cfg(test)]
mod tests {
    use super::of_bytes;

    fn jpeg(orientation: Option<u8>) -> Vec<u8> {
        let mut out = vec![0xff, 0xd8];
        if let Some(o) = orientation {
            let mut exif = b"Exif\0\0MM\0\x2a\0\0\0\x08\0\x01\x01\x12\0\x03\0\0\0\x01\0".to_vec();
            exif.extend([o, 0, 0, 0, 0, 0, 0]);
            out.extend([0xff, 0xe1, 0, exif.len() as u8 + 2]);
            out.extend(exif);
        }
        // A table, padding, then the frame: 640 x 480.
        out.extend([0xff, 0xdb, 0, 4, 1, 2, 0xff, 0xff, 0xc2, 0, 11, 8]);
        out.extend([0x01, 0xe0, 0x02, 0x80, 3, 0, 0, 0]);
        out
    }

    #[test]
    fn reads_each_format() {
        let mut png = b"\x89PNG\r\n\x1a\n\0\0\0\x0dIHDR".to_vec();
        png.extend([0, 0, 2, 0x80, 0, 0, 1, 0xe0]);
        assert_eq!(of_bytes(&png), Some((640, 480)));
        assert_eq!(of_bytes(b"GIF89a\x80\x02\xe0\x01"), Some((640, 480)));
        assert_eq!(of_bytes(&jpeg(None)), Some((640, 480)));
        let mut lossy = b"RIFF\0\0\0\0WEBPVP8 ".to_vec();
        lossy.extend([0; 10]);
        lossy.extend([0x80, 0x02, 0xe0, 0x01]);
        assert_eq!(of_bytes(&lossy), Some((640, 480)));
        let mut extended = b"RIFF\0\0\0\0WEBPVP8X".to_vec();
        extended.extend([0; 8]);
        extended.extend([0x7f, 0x02, 0, 0xdf, 0x01, 0]);
        assert_eq!(of_bytes(&extended), Some((640, 480)));
        let mut lossless = b"RIFF\0\0\0\0WEBPVP8L\0\0\0\0\x2f".to_vec();
        lossless.extend((639_u32 | 479 << 14).to_le_bytes());
        assert_eq!(of_bytes(&lossless), Some((640, 480)));
    }

    #[test]
    fn turns_a_jpeg_as_its_orientation_says() {
        assert_eq!(of_bytes(&jpeg(Some(1))), Some((640, 480)));
        assert_eq!(of_bytes(&jpeg(Some(6))), Some((480, 640)));
    }

    #[test]
    fn gives_up_on_anything_else() {
        for end in 0..jpeg(Some(6)).len() - 4 {
            let _ = of_bytes(&jpeg(Some(6))[..end]);
        }
        assert_eq!(of_bytes(&jpeg(None)[..12]), None);
        assert_eq!(of_bytes(b""), None);
        assert_eq!(of_bytes(b"<svg/>"), None);
        assert_eq!(of_bytes(b"GIF89a\0\0\0\0"), None);
    }
}
