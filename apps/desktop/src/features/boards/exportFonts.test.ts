import inter from "@fontsource-variable/inter/opsz.css?raw";
import { describe, expect, it } from "vitest";
import { partsFor, partsOf } from "./exportFonts";

describe("the fonts in an export", () => {
  const names = (text: string) => partsFor(text, partsOf(inter)).map((p) => p.name);

  it("are all the parts the app's CSS names", () => {
    expect(partsOf(inter).map((p) => p.name)).toEqual([
      "cyrillic-ext",
      "cyrillic",
      "greek-ext",
      "greek",
      "vietnamese",
      "latin-ext",
      "latin",
    ]);
  });

  it("are the parts with letters of the text", () => {
    expect(names("Plain")).toEqual(["latin"]);
    expect(names("Łódź")).toEqual(["latin-ext", "latin"]);
    expect(names("Привет")).toEqual(["cyrillic"]);
    expect(names("😀")).toEqual([]);
    expect(names("")).toEqual([]);
  });
});
