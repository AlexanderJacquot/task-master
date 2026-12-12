// A member's picture (ADR 047), made in the webview from an image the user picks: the
// middle square, scaled to 128×128, as WebP where the webview encodes it (WebKit does
// not: JPEG there). No new dependency; the server takes WebP, PNG or JPEG up to 64 KB.

export const PICTURE_SIZE = 128;
export const MAX_PICTURE_BYTES = 64 * 1024;

function toBlob(canvas: HTMLCanvasElement, type: string, quality: number): Promise<Blob | null> {
  return new Promise((resolve) => canvas.toBlob(resolve, type, quality));
}

/** The source rectangle: the largest centered square of a `width`×`height` image. */
export function centerSquare(width: number, height: number) {
  const side = Math.min(width, height);
  return { x: (width - side) / 2, y: (height - side) / 2, side };
}

/** The picked image as a picture's bytes. Throws when it cannot be read as an image. */
export async function makePicture(file: Blob): Promise<Uint8Array> {
  let bitmap: ImageBitmap;
  try {
    bitmap = await createImageBitmap(file);
  } catch {
    throw new Error("This file is not an image the app can read.");
  }
  const canvas = document.createElement("canvas");
  canvas.width = PICTURE_SIZE;
  canvas.height = PICTURE_SIZE;
  const context = canvas.getContext("2d");
  if (!context) {
    bitmap.close();
    throw new Error("The picture could not be drawn.");
  }
  const { x, y, side } = centerSquare(bitmap.width, bitmap.height);
  context.imageSmoothingQuality = "high";
  context.drawImage(bitmap, x, y, side, side, 0, 0, PICTURE_SIZE, PICTURE_SIZE);
  bitmap.close();
  for (const quality of [0.85, 0.7, 0.5]) {
    const webp = await toBlob(canvas, "image/webp", quality);
    // A webview that cannot encode WebP gives a PNG instead: use JPEG there.
    const blob = webp?.type === "image/webp" ? webp : await toBlob(canvas, "image/jpeg", quality);
    if (blob && blob.size <= MAX_PICTURE_BYTES) return new Uint8Array(await blob.arrayBuffer());
  }
  throw new Error("The picture is too large, even made smaller.");
}
