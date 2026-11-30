import { describe, expect, it } from "vitest";
import { imageFileName, withExtension } from "./imageFile";

describe("image files", () => {
  it("names the file after the title and the day", () => {
    expect(imageFileName("Q4 Roadmap: Café & more", "2026-11-21", "png", "roadmap")).toBe(
      "q4-roadmap-cafe-more-2026-11-21.png",
    );
    expect(imageFileName("🚀", "2026-11-21", "svg", "roadmap")).toBe("roadmap-2026-11-21.svg");
  });

  it("adds the extension when the dialog did not", () => {
    expect(withExtension("/tmp/plan", "png")).toBe("/tmp/plan.png");
    expect(withExtension("/tmp/plan.PNG", "png")).toBe("/tmp/plan.PNG");
    expect(withExtension("/tmp/plan.png", "svg")).toBe("/tmp/plan.png.svg");
  });
});
