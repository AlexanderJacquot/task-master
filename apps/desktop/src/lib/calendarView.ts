// What the calendar page draws and how, remembered per machine: which kinds of items show
// (its Show menu), and the task items greyed out with a right click. Drawing only: the
// planner, the sync and the items themselves are not affected.

import { create } from "zustand";
import type { Task, TimeBlock } from "./types";

/** The kinds the Show menu toggles: other calendars' events, meetings, and tasks (time
 * blocks, day plans and deadlines). */
export interface CalendarShow {
  events: boolean;
  meetings: boolean;
  tasks: boolean;
}

export const SHOW_ALL: CalendarShow = { events: true, meetings: true, tasks: true };

const SHOW_KEY = "task-master.calendar-show";
const GREYED_KEY = "task-master.calendar-greyed";
/** Oldest greyed items are forgotten past this many. */
const MAX_GREYED = 1000;

/** A greyed item. Day items carry their day: planned again elsewhere, they show normally. */
export const greyKey = {
  block: (block: Pick<TimeBlock, "id">) => `block:${block.id}`,
  plan: (task: Pick<Task, "id" | "today_on">) => `plan:${task.id}:${task.today_on}`,
  due: (task: Pick<Task, "id" | "due_date">) => `due:${task.id}:${task.due_date}`,
};

function read(key: string): unknown {
  try {
    return JSON.parse(localStorage.getItem(key) ?? "null");
  } catch {
    return null;
  }
}

function write(key: string, value: unknown) {
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch {
    // Not remembered; applies until the app restarts.
  }
}

function loadShow(): CalendarShow {
  const saved = read(SHOW_KEY) as Partial<CalendarShow> | null;
  return {
    events: saved?.events !== false,
    meetings: saved?.meetings !== false,
    tasks: saved?.tasks !== false,
  };
}

function loadGreyed(): string[] {
  const saved = read(GREYED_KEY);
  return Array.isArray(saved) ? saved.filter((k): k is string => typeof k === "string") : [];
}

interface CalendarViewStore {
  show: CalendarShow;
  /** Oldest first. */
  greyed: string[];
  setShow(changes: Partial<CalendarShow>): void;
  setGreyed(key: string, greyed: boolean): void;
  /** Reads what is remembered again (tests reset localStorage between cases). */
  reload(): void;
}

export const useCalendarView = create<CalendarViewStore>((set, get) => ({
  show: loadShow(),
  greyed: loadGreyed(),
  setShow(changes) {
    const show = { ...get().show, ...changes };
    write(SHOW_KEY, show);
    set({ show });
  },
  setGreyed(key, on) {
    const others = get().greyed.filter((k) => k !== key);
    const greyed = on ? [...others, key].slice(-MAX_GREYED) : others;
    write(GREYED_KEY, greyed);
    set({ greyed });
  },
  reload() {
    set({ show: loadShow(), greyed: loadGreyed() });
  },
}));

export function useGreyed(key: string): boolean {
  return useCalendarView((s) => s.greyed.includes(key));
}
