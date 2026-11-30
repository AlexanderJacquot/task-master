// What the engine's page needs from the app, over the store: the writes (each one undo
// step), and the elements as the store changes them.

import { patchElement } from "../../lib/boards";
import type { Attachment, BoardElement } from "../../lib/types";
import { addElements, deleteElements, ownImages, updateElements } from "../../store/actions";
import type { TaskStore } from "../../store/store";
import type { Writer } from "./engine/controller";
import type { Scene } from "./engine/scene";

/** Writes through the store; the scene shows it at once, before the store's next render. */
export function storeWriter(store: TaskStore, boardId: string, scene: Scene): Writer {
  return {
    add(elements) {
      // Images copied from another board need their file on this one.
      const own = ownImages(store, boardId, elements);
      scene.apply(own.elements);
      void addElements(store, boardId, own.elements, own.attachments);
    },
    update(patches) {
      const now = Date.now();
      const next: BoardElement[] = [];
      for (const { id, patch } of patches) {
        const e = scene.get(id);
        if (e) next.push(patchElement(e, patch, now));
      }
      scene.apply(next);
      void updateElements(store, boardId, patches);
    },
    remove(ids) {
      scene.remove(ids);
      void deleteElements(store, boardId, ids);
    },
  };
}

/** Adds image elements with their files, as one step. */
export function addImages(
  store: TaskStore,
  boardId: string,
  scene: Scene,
  elements: BoardElement[],
  attachments: Attachment[],
): void {
  scene.apply(elements);
  void addElements(store, boardId, elements, attachments);
}

type Elements = Record<string, BoardElement>;

/** Brings the scene from what it showed to what the store has now. */
export function syncScene(scene: Scene, before: Elements, after: Elements): boolean {
  const gone = Object.keys(before).filter((id) => !after[id]);
  const changed = Object.values(after).filter((e) => scene.get(e.id) !== e);
  // Shown at once by a write the core refused: never in the store, or no longer.
  if (!gone.length && !changed.length) return false;
  if (gone.length) scene.remove(gone);
  if (changed.length) scene.apply(changed);
  return true;
}
