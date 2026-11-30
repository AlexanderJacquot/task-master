// The built-in templates, from the core's files, for the picker. The core makes the boards.

import brainstorm from "../../../../../crates/core/src/boards/templates/brainstorm.json";
import kanban from "../../../../../crates/core/src/boards/templates/kanban.json";
import mindMap from "../../../../../crates/core/src/boards/templates/mind_map.json";
import retrospective from "../../../../../crates/core/src/boards/templates/retrospective.json";
import storyMap from "../../../../../crates/core/src/boards/templates/story_map.json";
import week from "../../../../../crates/core/src/boards/templates/week.json";
import type { BoardBackground, BoardElement, NewBoardElement } from "../../lib/types";
import { makeElement } from "./engine/make";

export interface BuiltInTemplate {
  key: string;
  name: string;
  about: string;
  background: BoardBackground;
  elements: Array<Partial<NewBoardElement> & Pick<NewBoardElement, "kind">>;
}

const FILES = { brainstorm, retrospective, kanban, mind_map: mindMap, story_map: storyMap, week };

/** In the order the core offers them. */
export const BUILT_IN = Object.entries(FILES).map(
  ([key, file]) => ({ key, ...file }) as unknown as BuiltInTemplate,
);

/** A template's elements, to draw. */
export function templateElements(template: BuiltInTemplate): BoardElement[] {
  return template.elements.map(({ from, to, ...e }, i) => {
    const box = { x: e.x ?? 0, y: e.y ?? 0, w: e.w ?? 0, h: e.h ?? 0 };
    const rank = `a${String(i).padStart(4, "0")}`;
    const made = makeElement(template.key, e.kind, box, rank, {});
    return {
      ...made,
      ...(e as Partial<BoardElement>),
      id: e.id ?? made.id,
      rank,
      from_id: from?.id ?? null,
      from_anchor: from?.anchor ?? null,
      to_id: to?.id ?? null,
      to_anchor: to?.anchor ?? null,
    };
  });
}
