// Switches for UI ideas being tried out (the Arcfolio exploration, docs/arcfolio-ideas.md).
// All off, and nothing in the app turns them on: only the demo page does
// (`ideas.html`, src/showcase/IdeasSwitcher.tsx).
import { useSyncExternalStore } from "react";

export const IDEAS = ["tags", "roadmap", "overview", "phases", "milestones"] as const;
export type Idea = (typeof IDEAS)[number];

let on: ReadonlySet<Idea> = new Set();
const listeners = new Set<() => void>();

export function setIdeas(next: Iterable<Idea>) {
  on = new Set(next);
  for (const listener of listeners) listener();
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}
const current = () => on;

export function useIdeas(): ReadonlySet<Idea> {
  return useSyncExternalStore(subscribe, current, current);
}

export function useIdea(idea: Idea): boolean {
  return useIdeas().has(idea);
}

/** "tags,roadmap" → those ideas; empty → all of them; "none" → none. */
export function parseIdeas(text: string): Idea[] {
  if (!text.trim()) return [...IDEAS];
  const names = text.split(",").map((name) => name.trim());
  return IDEAS.filter((idea) => names.includes(idea));
}
