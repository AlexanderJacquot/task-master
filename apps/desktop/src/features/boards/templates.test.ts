import { describe, expect, it } from "vitest";
import { shotOf } from "./engine/export";
import { Scene } from "./engine/scene";
import { BUILT_IN, templateElements } from "./templates";

const files = import.meta.glob("../../../../../crates/core/src/boards/templates/*.json");

describe("the built-in templates", () => {
  it("are all the core's", () => {
    const keys = Object.keys(files).map((path) => path.split("/").pop()?.replace(".json", ""));
    expect(BUILT_IN.map((t) => t.key).sort()).toEqual(keys.sort());
  });

  it.each(BUILT_IN)("$name can be drawn, and fits a sheet", (template) => {
    const scene = new Scene();
    const elements = templateElements(template);
    scene.load(elements);
    for (const e of elements) {
      for (const id of [e.frame_id, e.from_id, e.to_id]) if (id) expect(scene.get(id)).toBeTruthy();
      const frame = e.frame_id ? scene.get(e.frame_id) : undefined;
      if (!frame) continue;
      // What sits in a frame is inside it.
      expect(e.x).toBeGreaterThanOrEqual(frame.x);
      expect(e.x + e.w).toBeLessThanOrEqual(frame.x + frame.w);
      expect(e.y + e.h).toBeLessThanOrEqual(frame.y + frame.h);
    }
    const shot = shotOf(scene, { kind: "board" }, (text) => text.length * 8);
    expect(shot?.elements).toHaveLength(elements.length);
    expect(shot?.area.w).toBeLessThan(2500);
  });
});
