// The demo page (`showcase.html`): the real UI on sample data, without the Tauri shell.
// For README screenshots; development only (the release build has only index.html).
// Open http://localhost:1420/showcase.html#/<route> with `pnpm -C apps/desktop dev`.
// `ideas.html` is the same page with the UI ideas being tried out, and their switches.
import "./clock";
import { RouterProvider } from "@tanstack/react-router";
import { mockIPC, mockWindows } from "@tauri-apps/api/mocks";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import "../index.css";
import type { Api } from "../lib/api";
import { applyTheme } from "../lib/theme";
import type { Changes } from "../lib/types";
import { createUpdateStore, UpdateProvider } from "../lib/updater";
import { createAppRouter } from "../router";
import { StoreProvider } from "../store/context";
import { createTaskStore } from "../store/store";
import { fakeParse } from "../test/fixtures";
import { demoBoardElements, demoSnapshot } from "./demo";
import { IdeasSwitcher, startIdeas } from "./IdeasSwitcher";
import { demoCalendar, ideasSnapshot } from "./ideasDemo";

// Calls the UI makes straight to Tauri (window controls, events) answer nothing.
mockWindows("main");
mockIPC(() => null);

// ?theme=light|dark (default light, as in the app); &medieval for the medieval look.
const params = new URLSearchParams(location.search);
applyTheme(
  params.get("theme") === "dark" ? "dark" : "light",
  document.documentElement,
  params.has("medieval"),
);

const ideas = location.pathname.endsWith("/ideas.html");
if (ideas) startIdeas(params);
const snap = ideas ? ideasSnapshot() : demoSnapshot();
const empty: Changes = {
  batch_id: "demo",
  op_seq: 0,
  tasks: [],
  projects: [],
  epics: [],
  tags: [],
  views: [],
  statuses: [],
  attachments: [],
  time_blocks: [],
  agent_sessions: [],
  agent_notes: [],
  meetings: [],
  transcript_segments: [],
  terminal_sessions: [],
  notes: [],
  note_folders: [],
};
const api: Api = {
  snapshot: async () => snap,
  execute: async () => empty,
  undo: async () => null,
  redo: async () => null,
  search: async (text) =>
    snap.tasks.filter((t) => t.title.toLowerCase().includes(text.toLowerCase())).map((t) => t.id),
  taskActivity: async () => [],
  parseCapture: async (text) => fakeParse(text, snap),
  boardElements: async (id) => ({ elements: demoBoardElements(id), comments: [], head: 0 }),
  onChanged: async () => () => {},
  ...(ideas && { calendar: demoCalendar }),
};

const store = createTaskStore(api);
void store.getState().hydrate();
const updates = createUpdateStore({ check: async () => null, relaunch: async () => {} });

const root = document.getElementById("root");
if (!root) throw new Error("#root element missing");
createRoot(root).render(
  <StrictMode>
    <StoreProvider store={store} api={api}>
      <UpdateProvider value={updates}>
        <RouterProvider router={createAppRouter()} />
        {ideas && <IdeasSwitcher />}
      </UpdateProvider>
    </StoreProvider>
  </StrictMode>,
);
