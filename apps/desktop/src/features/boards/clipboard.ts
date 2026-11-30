// Copy and paste of board elements, within and across boards. The system clipboard gets
// their text; the elements themselves are kept here, and used while the clipboard still
// holds that text.

import type { BoardElement } from "../../lib/types";

let held: { elements: BoardElement[]; text: string } | null = null;

/** Keeps the elements; returns what goes on the system clipboard. */
export function holdCopy(elements: BoardElement[]): string {
  const text = elements
    .map((e) => e.text?.trim())
    .filter(Boolean)
    .join("\n");
  // Something to recognise when nothing has text.
  held = { elements, text: text || `${elements.length} board elements` };
  return held.text;
}

/** The copied elements, if the clipboard still holds their text. */
export function heldCopy(clipboardText: string): BoardElement[] | null {
  // Line breaks come back as CRLF on Windows.
  return held && held.text === clipboardText.replace(/\r\n/g, "\n") ? held.elements : null;
}
