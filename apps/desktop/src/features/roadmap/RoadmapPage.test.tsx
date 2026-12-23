// @vitest-environment jsdom
import { createMemoryHistory, RouterProvider } from "@tanstack/react-router";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import type { Api } from "../../lib/api";
import { isoDate } from "../../lib/dates";
import { saveOpenOnDoubleClick } from "../../lib/roadmapPrefs";
import type { Command, Epic, Project, RoadmapImage, Task } from "../../lib/types";
import { createAppRouter } from "../../router";
import { StoreProvider } from "../../store/context";
import { createTaskStore } from "../../store/store";
import { fakeParse, project, STATUS, snapshot, task } from "../../test/fixtures";
import { pickOption } from "../../test/select";
import { NAME_WIDTH } from "./RoadmapChart";
import {
  LAYOUT_KEY,
  loadDayWidth,
  loadFilter,
  loadLayout,
  loadRowHeight,
  PAGES_ROW_HEIGHT,
} from "./saved";
import { addDays, addWorkingDays, DAY_WIDTH, dayNumber, ZOOM_FACTOR } from "./timeline";

// Exporting draws in the core and asks where to save: the test keeps what would be saved.
const exported = vi.hoisted(() => [] as { image: RoadmapImage; format: string }[]);
vi.mock("./exportImage", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./exportImage")>()),
  saveImageAs: async (image: RoadmapImage, format: string) => {
    exported.push({ image, format });
    return `/tmp/roadmap.${format}`;
  },
}));

afterEach(() => {
  cleanup();
  localStorage.clear();
  exported.length = 0;
});

const today = isoDate();
const day = (n: number) => addDays(today, n);

function epic(overrides: Partial<Epic>): Epic {
  return {
    id: "e",
    project_id: null,
    name: "Epic",
    color: null,
    icon: null,
    description: null,
    target_date: null,
    state: "active",
    rank: "a",
    created_at: 1,
    updated_at: 1,
    deleted_at: null,
    ...overrides,
  };
}

async function setup(
  data: { tasks?: Task[]; epics?: Epic[]; projects?: Project[] },
  path = "/roadmap",
) {
  const commands: Command[][] = [];
  const api: Api = {
    snapshot: async () => snapshot(data),
    execute: async (batch) => {
      commands.push(batch);
      return {
        batch_id: "batch",
        op_seq: 1,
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
    },
    undo: async () => null,
    redo: async () => null,
    search: async () => [],
    taskActivity: async () => [],
    parseCapture: async (text) => fakeParse(text),
    onChanged: async () => () => {},
  };
  const store = createTaskStore(api);
  await store.getState().hydrate();
  render(
    <StoreProvider store={store} api={api}>
      <RouterProvider router={createAppRouter(createMemoryHistory({ initialEntries: [path] }))} />
    </StoreProvider>,
  );
  await screen.findByRole("application", { name: "Roadmap timeline" }).catch(() => null);
  return { store, commands };
}

const timeline = () => screen.getByRole("application", { name: "Roadmap timeline" });
const bar = (title: string) => screen.getByRole("button", { name: new RegExp(`^${title}, `) });
const left = (title: string) => Number.parseFloat(bar(title).style.left);

const timescale = (name: string) =>
  within(screen.getByRole("group", { name: "Timescale" })).getByRole("button", { name });
const pressed = (name: string) => timescale(name).getAttribute("aria-pressed") === "true";
const barWidth = (title: string) => Number.parseFloat(bar(title).style.width);

function drag(from: HTMLElement, startX: number, endX: number, finish = true) {
  fireEvent.pointerDown(from, { button: 0, pointerId: 1, clientX: startX, clientY: 10 });
  fireEvent.pointerMove(timeline(), { pointerId: 1, clientX: endX, clientY: 10 });
  if (finish) fireEvent.pointerUp(timeline(), { pointerId: 1, clientX: endX, clientY: 10 });
}

// ---------------------------------------------------------------------------------------
// The roadmap of epics

it("is next to Lineage and shows epics across projects, moving a target date by dragging", async () => {
  const shop = project({ name: "Shop" });
  const launch = epic({ id: "e1", name: "Launch", project_id: shop.id, target_date: day(14) });
  const polish = epic({ id: "e2", name: "Polish", target_date: day(30), rank: "b" });
  const done = task({ epic_id: "e1", status_id: STATUS.done });
  const open = task({ epic_id: "e1" });
  const { store, commands } = await setup({
    epics: [launch, polish],
    projects: [shop],
    tasks: [done, open],
  });
  const links = within(screen.getByRole("navigation"))
    .getAllByRole("link")
    .map((link) => link.textContent);
  expect(links.indexOf("Roadmap")).toBe(links.indexOf("Lineage") + 1);
  expect(screen.getByRole("heading", { name: "Roadmap" })).toBeTruthy();
  expect(screen.getByRole("button", { name: "Fold Shop" })).toBeTruthy();
  expect(screen.getByRole("button", { name: "Fold No project" })).toBeTruthy();
  // Progress: one of its two tasks is done.
  expect(bar("Launch").querySelector("[data-progress]")?.getAttribute("data-progress")).toBe("50");

  const width = DAY_WIDTH.month;
  const before = left("Launch");
  drag(bar("Launch"), 100, 100 + 7 * width, false);
  expect(left("Launch")).toBe(before + 7 * width);
  fireEvent.keyDown(timeline(), { key: "Escape" });
  expect(left("Launch")).toBe(before);
  expect(commands).toHaveLength(0);

  drag(bar("Launch"), 100, 100 + 7 * width);
  await waitFor(() => expect(store.getState().epics.e1?.target_date).toBe(day(21)));
  expect(commands.at(-1)).toEqual([
    { type: "update_epic", id: "e1", changes: [{ target_date: day(21) }] },
  ]);
  // The start is the roadmap's, kept on this machine; the bar keeps its length.
  expect(loadLayout().starts.e1).toBe(addDays(addWorkingDays(day(14), -9), 7));
  expect(left("Launch")).toBe(before + 7 * width);
});

it("filters epics by project, with epics without one shown by their tasks, and hides done ones", async () => {
  const shop = project({ name: "Shop" });
  const blog = project({ name: "Blog" });
  const own = epic({ id: "e1", name: "Checkout", project_id: shop.id, target_date: day(5) });
  const shared = epic({ id: "e2", name: "Branding", target_date: day(6), rank: "b" });
  const elsewhere = epic({ id: "e3", name: "Posts", project_id: blog.id, target_date: day(7) });
  const finished = epic({ id: "e4", name: "Old", state: "done", target_date: day(-3) });
  const logo = task({ epic_id: "e2", project_id: shop.id });
  await setup({ epics: [own, shared, elsewhere, finished], projects: [shop, blog], tasks: [logo] });
  expect(screen.queryByRole("button", { name: /^Old, / })).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Filter roadmap by project" }));
  fireEvent.click(await screen.findByRole("checkbox", { name: "Shop" }));
  await waitFor(() => expect(screen.queryByRole("button", { name: /^Posts, / })).toBeNull());
  expect(bar("Checkout")).toBeTruthy();
  expect(bar("Branding")).toBeTruthy();
  await pickOption(
    screen.getByRole("combobox", { name: "Filter roadmap by state" }),
    "Active, done and dropped",
  );
  await pickOption(screen.getByRole("combobox", { name: "Group roadmap" }), "No groups");
  expect(screen.queryByRole("button", { name: "Fold Shop" })).toBeNull();
});

it("links epics through their tasks' prerequisites and flags one that starts too early", async () => {
  const api = epic({ id: "a", name: "API", target_date: day(10) });
  const app = epic({ id: "b", name: "App", target_date: day(12), rank: "b" });
  const endpoint = task({ epic_id: "a" });
  const screenTask = task({ epic_id: "b", dependency_ids: [endpoint.id] });
  await setup({ epics: [api, app], tasks: [endpoint, screenTask] });
  expect(document.querySelectorAll("[data-link]")).toHaveLength(1);
  expect(document.querySelectorAll("[data-late]")).toHaveLength(1);
  expect(screen.getByText(/1 epic starts before an epic it waits on ends/)).toBeTruthy();
  expect(bar("App").title).toContain("“API”");
});

it("schedules an epic from its Schedule button, and opens its timeline from its name", async () => {
  const later = epic({ id: "e1", name: "Later" });
  const { store } = await setup({ epics: [later] });
  fireEvent.click(screen.getByRole("button", { name: "Schedule Later from today" }));
  await waitFor(() =>
    expect(store.getState().epics.e1?.target_date).toBe(addWorkingDays(today, 9)),
  );
  expect(loadLayout().starts.e1).toBe(today);

  fireEvent.click(screen.getByRole("button", { name: "Open the timeline of Later" }));
  expect(await screen.findByRole("heading", { name: "Later" })).toBeTruthy();
  fireEvent.click(screen.getByRole("link", { name: "Roadmap /" }));
  expect(await screen.findByRole("heading", { name: "Roadmap" })).toBeTruthy();
});

/** Presses and releases a bar without moving it, as a click does. */
function click(title: string) {
  fireEvent.pointerDown(bar(title), { button: 0, pointerId: 1, clientX: 50, clientY: 10 });
  fireEvent.pointerUp(timeline(), { pointerId: 1, clientX: 50, clientY: 10 });
}

it("opens an epic's timeline by double-clicking its bar, unless that is turned off", async () => {
  const launch = epic({ id: "e1", name: "Launch", target_date: day(20) });
  const other = epic({ id: "e2", name: "Other", target_date: day(30) });
  const { store, commands } = await setup({ epics: [launch, other] });
  // One click selects; clicks on two bars, or a drag between them, are no double-click.
  click("Launch");
  click("Other");
  drag(bar("Launch"), 0, DAY_WIDTH.month * 3);
  await waitFor(() => expect(store.getState().pending).toBe(0));
  click("Launch");
  expect(screen.getByRole("heading", { name: "Roadmap" })).toBeTruthy();
  click("Launch");
  expect(await screen.findByRole("heading", { name: "Launch" })).toBeTruthy();
  expect(commands).toHaveLength(1); // only the drag changed a date
  cleanup();

  saveOpenOnDoubleClick(false);
  await setup({ epics: [launch] });
  click("Launch");
  click("Launch");
  expect(screen.getByRole("heading", { name: "Roadmap" })).toBeTruthy();
  expect(bar("Launch").getAttribute("aria-pressed")).toBe("true");
});

it("removes an epic from the roadmap from its right-click menu, clearing its target date", async () => {
  const launch = epic({ id: "e1", name: "Launch", target_date: day(14) });
  localStorage.setItem(LAYOUT_KEY, JSON.stringify({ starts: { e1: day(2) } }));
  const { store, commands } = await setup({ epics: [launch] });
  fireEvent.contextMenu(bar("Launch"));
  fireEvent.click(await screen.findByRole("menuitem", { name: /Remove from the roadmap/ }));
  await waitFor(() => expect(store.getState().epics.e1?.target_date).toBeNull());
  expect(commands.at(-1)).toEqual([
    { type: "update_epic", id: "e1", changes: [{ target_date: null }] },
  ]);
  // The roadmap forgets where it started; the row stays, ready to be scheduled again.
  expect(loadLayout().starts.e1).toBeUndefined();
  expect(screen.queryByRole("button", { name: /^Launch, / })).toBeNull();
  expect(screen.getByRole("button", { name: "Schedule Launch from today" })).toBeTruthy();
});

it("removes an epic from the roadmap with the button beside its name", async () => {
  const launch = epic({ id: "e1", name: "Launch", target_date: day(14) });
  const { store } = await setup({ epics: [launch] });
  fireEvent.click(screen.getByRole("button", { name: "Remove Launch from the roadmap" }));
  await waitFor(() => expect(store.getState().epics.e1?.target_date).toBeNull());
});

// ---------------------------------------------------------------------------------------
// An epic's task timeline

it("moves, resizes and nudges a task's bar on its epic's timeline", async () => {
  const launch = epic({ id: "e1", name: "Launch" });
  const build = task({ title: "Build", epic_id: "e1", due_date: day(10) });
  const other = task({ title: "Elsewhere", due_date: day(4) });
  const { store, commands } = await setup(
    { epics: [launch], tasks: [build, other] },
    "/roadmap?epic=e1",
  );
  expect(screen.getByRole("heading", { name: "Launch" })).toBeTruthy();
  expect(screen.queryByRole("button", { name: /^Elsewhere, / })).toBeNull();
  const width = DAY_WIDTH.week;
  drag(bar("Build"), 200, 200 + 2 * width);
  await waitFor(() => expect(store.getState().tasks[build.id]?.due_date).toBe(day(12)));
  expect(commands.at(-1)).toEqual([
    { type: "update_task", id: build.id, changes: [{ due_date: day(12) }] },
  ]);
  expect(loadLayout().starts[build.id]).toBe(day(12));
  await waitFor(() => expect(store.getState().pending).toBe(0));

  const startHandle = bar("Build").querySelector("[data-handle='start']") as HTMLElement;
  drag(startHandle, 200, 200 - 3 * width);
  await waitFor(() => expect(loadLayout().starts[build.id]).toBe(day(9)));
  expect(commands).toHaveLength(1);

  fireEvent.keyDown(bar("Build"), { key: "ArrowRight", ctrlKey: true });
  await waitFor(() => expect(store.getState().tasks[build.id]?.due_date).toBe(day(13)));
  await waitFor(() => expect(store.getState().pending).toBe(0));
  fireEvent.keyDown(bar("Build"), { key: "ArrowLeft", altKey: true, shiftKey: true });
  await waitFor(() => expect(loadLayout().starts[build.id]).toBe(day(2)));
  expect(store.getState().tasks[build.id]?.due_date).toBe(day(13));
});

it("removes a task's bar with Delete, clearing its due date, and ignores a Ctrl+click drag", async () => {
  const launch = epic({ id: "e1", name: "Launch" });
  const build = task({ title: "Build", epic_id: "e1", due_date: day(10) });
  const draw = task({ title: "Draw me", epic_id: "e1" });
  const { store, commands } = await setup(
    { epics: [launch], tasks: [build, draw] },
    "/roadmap?epic=e1",
  );
  // Ctrl+click is a right-click on macOS: no bar is drawn.
  const track = document.querySelector(`[data-track='${draw.id}']`) as HTMLElement;
  fireEvent.pointerDown(track, { button: 0, ctrlKey: true, pointerId: 1, clientX: 10 });
  fireEvent.pointerUp(timeline(), { pointerId: 1, clientX: 10 });
  expect(commands).toHaveLength(0);

  fireEvent.keyDown(bar("Build"), { key: "Delete" });
  await waitFor(() => expect(store.getState().tasks[build.id]?.due_date).toBeNull());
  expect(commands.at(-1)).toEqual([
    { type: "update_task", id: build.id, changes: [{ due_date: null }] },
  ]);
  expect(screen.getByRole("button", { name: "Schedule Build from today" })).toBeTruthy();
});

it("schedules a task by drawing across its row, and lists subtasks under their parent", async () => {
  const launch = epic({ id: "e1", name: "Launch" });
  const parent = task({ title: "Parent", epic_id: "e1", due_date: day(6) });
  const child = task({ title: "Child", epic_id: "e1", parent_id: parent.id, due_date: day(2) });
  const draw = task({ title: "Draw me", epic_id: "e1" });
  const { store } = await setup(
    { epics: [launch], tasks: [parent, child, draw] },
    "/roadmap?epic=e1",
  );
  const names = screen
    .getAllByRole("button", { name: /^Open / })
    .map((button) => button.textContent);
  expect(names).toEqual(["Parent", "Child", "Draw me"]);

  const track = document.querySelector(`[data-track='${draw.id}']`) as HTMLElement;
  const width = DAY_WIDTH.week;
  drag(track, 10 * width + 1, 13 * width + 1);
  await waitFor(() => expect(store.getState().tasks[draw.id]?.due_date).toBeTruthy());
  const due = store.getState().tasks[draw.id]?.due_date ?? "";
  expect(dayNumber(due) - dayNumber(loadLayout().starts[draw.id] ?? "")).toBe(3);

  fireEvent.click(screen.getByRole("checkbox", { name: "Show subtasks" }));
  expect(screen.queryByRole("button", { name: "Open Child" })).toBeNull();
});

it("draws the epic's target date across its tasks, flags tasks past it, and moves it", async () => {
  const launch = epic({ id: "e1", name: "Launch", target_date: day(7) });
  const a = task({ title: "Design", epic_id: "e1", due_date: day(4) });
  const b = task({ title: "Develop", epic_id: "e1", due_date: day(9), dependency_ids: [a.id] });
  localStorage.setItem(LAYOUT_KEY, JSON.stringify({ starts: { [b.id]: day(3) } }));
  const { store, commands } = await setup({ epics: [launch], tasks: [a, b] }, "/roadmap?epic=e1");
  expect(screen.getByTestId("deadline-line")).toBeTruthy();
  expect(screen.getByText(/1 task ends after the target date/)).toBeTruthy();
  expect(screen.getByText(/1 task starts before a prerequisite ends/)).toBeTruthy();
  expect(bar("Develop").title).toContain("target date");

  const target = screen.getByRole("button", { name: /^Target date of Launch/ });
  fireEvent.keyDown(target, { key: "ArrowRight", shiftKey: true });
  await waitFor(() => expect(store.getState().epics.e1?.target_date).toBe(day(14)));
  expect(commands.at(-1)).toEqual([
    { type: "update_epic", id: "e1", changes: [{ target_date: day(14) }] },
  ]);
  await waitFor(() => expect(screen.queryByText(/ends after the target date/)).toBeNull());
});

it("opens an epic's timeline from the epic's page", async () => {
  const launch = epic({ id: "e1", name: "Launch" });
  await setup({ epics: [launch] }, "/epic/e1");
  fireEvent.click(await screen.findByRole("button", { name: "Timeline" }));
  expect(await screen.findByRole("link", { name: "Roadmap /" })).toBeTruthy();
  expect(screen.getByRole("heading", { name: "Launch" })).toBeTruthy();
});

// ---------------------------------------------------------------------------------------
// Zoom

/** Ctrl+wheel at `clientX`; false when the chart took the event. */
const pinchAt = (clientX: number, deltaY: number) =>
  fireEvent.wheel(timeline(), { ctrlKey: true, deltaY, clientX });

it("zooms the timeline with Ctrl+wheel, keeping the day under the pointer in place", async () => {
  const launch = epic({ id: "e1", name: "Launch", target_date: day(20) });
  await setup({ epics: [launch] });
  const days = 10;
  const dayWidth = () => barWidth("Launch") / addedDays();
  function addedDays() {
    return dayNumber(day(20)) - dayNumber(addWorkingDays(day(20), -(days - 1))) + 1;
  }
  expect(dayWidth()).toBeCloseTo(DAY_WIDTH.month);

  // Plain scrolling stays the browser's.
  expect(fireEvent.wheel(timeline(), { deltaY: -100 })).toBe(true);
  expect(dayWidth()).toBeCloseTo(DAY_WIDTH.month);

  const pointer = NAME_WIDTH + 200;
  const underPointer = () => (timeline().scrollLeft + 200 - left("Launch")) / dayWidth();
  const before = underPointer();
  // Taken by the chart, so the interface does not zoom as well.
  for (let i = 0; i < 4; i++) expect(pinchAt(pointer, -100)).toBe(false);
  expect(dayWidth()).toBeGreaterThan(DAY_WIDTH.month * 2);
  expect(pressed("Weeks")).toBe(true);
  expect(underPointer()).toBeCloseTo(before, 6);
  expect(loadFilter("epics").zoom).toBe("week");

  // Over the zoom controls too.
  const controls = screen.getByRole("group", { name: "Timescale" });
  expect(fireEvent.wheel(controls, { ctrlKey: true, deltaY: 1, clientX: pointer })).toBe(false);

  for (let i = 0; i < 12; i++) pinchAt(pointer, 100);
  expect(pressed("Quarters")).toBe(true);
  expect(underPointer()).toBeCloseTo(before, 6);
});

it("zooms with the controls and keys, fits everything, and remembers the exact width", async () => {
  const launch = epic({ id: "e1", name: "Launch", target_date: day(20) });
  await setup({ epics: [launch] });
  const start = barWidth("Launch");
  fireEvent.click(screen.getByRole("button", { name: "Zoom in" }));
  expect(barWidth("Launch")).toBeCloseTo(start * ZOOM_FACTOR);
  fireEvent.keyDown(timeline(), { key: "-" });
  expect(barWidth("Launch")).toBeCloseTo(start);
  fireEvent.keyDown(bar("Launch"), { key: "+" });
  expect(barWidth("Launch")).toBeCloseTo(start * ZOOM_FACTOR);
  // Ctrl+0 is the interface zoom's.
  expect(fireEvent.keyDown(timeline(), { key: "0", ctrlKey: true })).toBe(true);
  expect(barWidth("Launch")).toBeCloseTo(start * ZOOM_FACTOR);
  expect(loadDayWidth("epics", "month")).toBeCloseTo(DAY_WIDTH.month * ZOOM_FACTOR);

  // The standard width of a timescale, even from within it.
  fireEvent.click(timescale("Months"));
  expect(barWidth("Launch")).toBeCloseTo(start);

  // Fit: the one bar fills the pane (1000px in tests), inside its margins.
  fireEvent.click(screen.getByRole("button", { name: "Fit view" }));
  expect(barWidth("Launch")).toBeCloseTo(1000 - NAME_WIDTH - 48);
  expect(left("Launch") - timeline().scrollLeft).toBeCloseTo(24);
  expect(pressed("Days")).toBe(true);
});

// ---------------------------------------------------------------------------------------
// Saved views

it("makes rows taller or shorter, wrapping long names, and remembers it", async () => {
  const long = "A long epic name that needs more than one line to be read in full";
  await setup({
    epics: [
      epic({ id: "e1", name: long, target_date: day(20) }),
      epic({ id: "e2", name: "Docs", target_date: day(30), rank: "b" }),
    ],
  });
  const row = (id: string) => timeline().querySelector<HTMLElement>(`[data-row="${id}"]`);
  const name = () => screen.getByRole("button", { name: `Open the timeline of ${long}` });
  const taller = screen.getByRole("button", { name: "Taller rows" });
  const shorter = screen.getByRole("button", { name: "Shorter rows" });
  const e2Top = () => Number.parseFloat(row("e2")?.style.top ?? "");
  const top = e2Top();
  expect(row("e1")?.style.height).toBe("36px");
  expect(name().className).toContain("truncate");

  fireEvent.click(taller);
  expect(row("e1")?.style.height).toBe("48px");
  expect(e2Top()).toBe((top / 36) * 48);
  expect(name().className).toContain("line-clamp-2");
  expect(loadRowHeight(PAGES_ROW_HEIGHT)).toBe(48);

  fireEvent.click(taller);
  fireEvent.click(taller);
  expect(row("e1")?.style.height).toBe("88px");
  expect(name().className).toContain("line-clamp-3");
  expect((taller as HTMLButtonElement).disabled).toBe(true);

  for (let i = 0; i < 5; i++) fireEvent.click(shorter);
  expect(row("e1")?.style.height).toBe("28px");
  expect((shorter as HTMLButtonElement).disabled).toBe(true);
  expect(loadRowHeight(PAGES_ROW_HEIGHT)).toBe(28);
});

it("keeps one row height for the roadmap and an epic's timeline, and narrow bars on one line", async () => {
  localStorage.setItem("task-master.roadmap-row-height", JSON.stringify({ pages: 64 }));
  localStorage.setItem(LAYOUT_KEY, JSON.stringify({ starts: { t1: day(2), t2: day(2) } }));
  const launch = epic({ id: "e1", name: "Launch", target_date: day(20) });
  await setup(
    {
      epics: [launch],
      tasks: [
        task({ id: "t1", title: "Short", epic_id: "e1", due_date: day(2), rank: "a" }),
        task({ id: "t2", title: "Long one", epic_id: "e1", due_date: day(12), rank: "b" }),
      ],
    },
    "/roadmap?epic=e1",
  );
  expect(timeline().querySelector<HTMLElement>('[data-row="t1"]')?.style.height).toBe("64px");
  fireEvent.click(timescale("Days"));
  // A one-day bar is too narrow to wrap; a longer one wraps onto the row's three lines.
  const label = (title: string) => bar(title).querySelector("span.relative")?.className ?? "";
  expect(label("Short")).toContain("truncate");
  expect(label("Long one")).toContain("line-clamp-3");
});

it("saves the roadmap as a view, reopens it, and saves, reverts or deletes edits", async () => {
  const launch = epic({ id: "e1", name: "Launch", target_date: day(20) });
  const { commands } = await setup({ epics: [launch] });
  fireEvent.click(timescale("Days"));
  fireEvent.keyDown(bar("Launch"), { key: "ArrowLeft", altKey: true });
  fireEvent.click(screen.getByRole("button", { name: "Save as view" }));
  const name = screen.getByPlaceholderText("Name of the new view");
  fireEvent.change(name, { target: { value: "Q1 plan" } });
  fireEvent.keyDown(name, { key: "Enter" });

  await waitFor(() => expect(commands.at(-1)?.[0]).toMatchObject({ type: "create_view" }));
  const start = loadLayout().starts.e1 ?? "";
  expect(commands.at(-1)?.[0]).toMatchObject({
    view: {
      name: "Q1 plan",
      spec: {
        scope: { kind: "all" },
        lineage: null,
        roadmap: { epic: null, zoom: "day", group: "project", starts: { e1: start } },
      },
    },
  });

  expect(await screen.findByRole("heading", { name: /Q1 plan/ })).toBeTruthy();
  const nav = screen.getByRole("navigation");
  fireEvent.click(within(nav).getByRole("button", { name: /Saved views/ }));
  expect(within(nav).getByRole("link", { name: "Q1 plan" })).toBeTruthy();
  expect(screen.queryByRole("button", { name: "Save view" })).toBeNull();

  // Moving a bar's start is a draft: Revert puts it back; this machine's roadmap is untouched.
  const before = left("Launch");
  fireEvent.keyDown(bar("Launch"), { key: "ArrowLeft", altKey: true });
  expect(left("Launch")).toBe(before - DAY_WIDTH.day);
  expect(loadLayout().starts.e1).toBe(start);
  fireEvent.click(await screen.findByRole("button", { name: "Revert" }));
  await waitFor(() => expect(left("Launch")).toBe(before));

  // A filter change is a draft too.
  await pickOption(screen.getByRole("combobox", { name: "Group roadmap" }), "No groups");
  fireEvent.click(await screen.findByRole("button", { name: "Save view" }));
  await waitFor(() => expect(commands.at(-1)?.[0]).toMatchObject({ type: "update_view" }));
  expect(commands.at(-1)?.[0]).toMatchObject({
    changes: [{ spec: { roadmap: { group: "none" } } }],
  });
  await waitFor(() => expect(screen.queryByRole("button", { name: "Save view" })).toBeNull());

  fireEvent.click(screen.getByRole("button", { name: "Delete view" }));
  await waitFor(() => expect(commands.at(-1)?.[0]).toMatchObject({ type: "delete_view" }));
  expect(await screen.findByRole("heading", { name: "Roadmap" })).toBeTruthy();
});

it("saves an epic's timeline as a view that reopens on that epic", async () => {
  const launch = epic({ id: "e1", name: "Launch" });
  const build = task({ title: "Build", epic_id: "e1", due_date: day(3) });
  const { commands } = await setup({ epics: [launch], tasks: [build] }, "/roadmap?epic=e1");
  fireEvent.click(screen.getByRole("button", { name: "Save as view" }));
  const name = screen.getByPlaceholderText("Name of the new view");
  fireEvent.change(name, { target: { value: "Launch plan" } });
  fireEvent.keyDown(name, { key: "Enter" });
  await waitFor(() => expect(commands.at(-1)?.[0]).toMatchObject({ type: "create_view" }));
  expect(commands.at(-1)?.[0]).toMatchObject({
    view: { spec: { roadmap: { epic: "e1", zoom: "week" }, show_subtasks: true } },
  });
  expect(await screen.findByRole("heading", { name: /Launch plan/ })).toBeTruthy();
  expect(screen.getByText(/The tasks of Launch/)).toBeTruthy();
  expect(bar("Build")).toBeTruthy();
});

// ---------------------------------------------------------------------------------------
// Export image

it("exports the roadmap as an image of its bars only, leaving out unscheduled epics", async () => {
  const shop = project({ name: "Shop" });
  const later = project({ name: "Later", rank: "b" });
  const launch = epic({ id: "e1", name: "Launch", project_id: shop.id, target_date: day(14) });
  const idea = epic({ id: "e2", name: "Idea", project_id: later.id, rank: "b" });
  const loose = epic({ id: "e3", name: "Loose", project_id: shop.id, rank: "c" });
  await setup({ epics: [launch, idea, loose], projects: [shop, later] });
  // On the page (epics without a target date are shown by default): both groups, and the
  // epics without a target date as empty rows.
  expect(screen.getByRole("button", { name: "Fold Later" })).toBeTruthy();
  expect(screen.getByRole("button", { name: "Schedule Loose from today" })).toBeTruthy();

  fireEvent.keyDown(screen.getByRole("button", { name: /Export image/ }), { key: "Enter" });
  fireEvent.click(await screen.findByRole("menuitem", { name: "Save as SVG…" }));
  await screen.findByText("Saved the image to /tmp/roadmap.svg");
  const saved = exported[0];
  expect(saved?.format).toBe("svg");
  expect(saved?.image.title).toBe("Roadmap");
  expect(saved?.image.name_header).toBe("Epic");
  expect(saved?.image.rows).toEqual([
    expect.objectContaining({ kind: "group", label: "Shop", count: 1, end: day(14) }),
    expect.objectContaining({ kind: "item", id: "e1", title: "Launch", end: day(14) }),
  ]);
  expect(saved?.image.subtitle).toMatch(/^Epics across projects · 1 epic · /);
});

it("exports an epic's timeline with its target date, and is off with nothing scheduled", async () => {
  const launch = epic({ id: "e1", name: "Launch", target_date: day(20) });
  const planned = task({ title: "Plan", epic_id: "e1", due_date: day(5) });
  const unplanned = task({ title: "Someday", epic_id: "e1" });
  await setup({ epics: [launch], tasks: [planned, unplanned] }, "/roadmap?epic=e1");
  fireEvent.keyDown(screen.getByRole("button", { name: /Export image/ }), { key: "Enter" });
  fireEvent.click(await screen.findByRole("menuitem", { name: "Save as PNG…" }));
  await screen.findByText("Saved the image to /tmp/roadmap.png");
  const image = exported[0]?.image;
  expect(image?.title).toBe("Launch");
  expect(image?.deadline).toEqual({ date: day(20), label: "Launch" });
  expect(image?.rows.map((row) => row.kind === "item" && row.title)).toEqual(["Plan"]);
  cleanup();

  await setup({ epics: [epic({ id: "e2", name: "Bare" })] });
  const button = screen.getByRole("button", { name: /Export image/ }) as HTMLButtonElement;
  expect(button.disabled).toBe(true);
});

it("drags the chart with the middle button, without selecting, moving or drawing a bar", async () => {
  const launch = epic({ id: "e1", name: "Launch", target_date: day(14) });
  const later = epic({ id: "e2", name: "Later", rank: "b" });
  const { commands } = await setup({ epics: [launch, later] });
  const chart = timeline();
  // jsdom has no layout: give the chart writable scroll offsets.
  for (const prop of ["scrollLeft", "scrollTop"])
    Object.defineProperty(chart, prop, { configurable: true, writable: true, value: 100 });
  const track = (id: string) => document.querySelector(`[data-track="${id}"]`) as HTMLElement;
  const before = left("Launch");

  // From a bar, its row's empty track and an unscheduled row's track.
  for (const from of [bar("Launch"), track("e1"), track("e2")]) {
    chart.scrollLeft = 100;
    chart.scrollTop = 100;
    fireEvent.pointerDown(from, { button: 1, pointerId: 1, clientX: 300, clientY: 80 });
    fireEvent.pointerMove(chart, { pointerId: 1, clientX: 260, clientY: 110 });
    expect(chart.dataset.panning).toBe("");
    expect(chart.scrollLeft).toBe(140);
    expect(chart.scrollTop).toBe(70);
    fireEvent.pointerUp(chart, { pointerId: 1, clientX: 260, clientY: 110 });
    expect(chart.dataset.panning).toBeUndefined();
  }
  expect(left("Launch")).toBe(before);
  expect(bar("Launch").getAttribute("aria-pressed")).toBe("false");
  expect(screen.queryByRole("button", { name: /^Later, / })).toBeNull();
  expect(commands).toHaveLength(0);
});

// ---------------------------------------------------------------------------------------
// Milestones (ADR 056)

const onLine = (title: string) =>
  within(screen.getByRole("list", { name: "Milestones and events" })).getByRole("button", {
    name: new RegExp(`^Milestone ${title}, `),
  });
const marksOf = (id: string) => [
  ...document.querySelectorAll<HTMLElement>(`[data-milestone="${id}"]`),
];

it("slides a milestone along the line and on its epic's row, and opens it with a click", async () => {
  const launch = epic({ id: "e1", name: "Launch", target_date: day(30) });
  const beta = task({ id: "m1", title: "Beta", epic_id: "e1", due_date: day(10), milestone: true });
  const { store, commands } = await setup({ epics: [launch], tasks: [beta] });
  const [line, row] = marksOf("m1");
  if (!line || !row) throw new Error("expected a diamond on the line and one on the row");
  const width = DAY_WIDTH.month;
  const at = (el: HTMLElement) => Number.parseFloat(el.style.left);
  const [lineAt, rowAt] = [at(line), at(row)];

  // Both follow the pointer; Escape puts them back.
  drag(line, 100, 100 + 3 * width, false);
  expect(marksOf("m1").map(at)).toEqual([lineAt + 3 * width, rowAt + 3 * width]);
  fireEvent.keyDown(timeline(), { key: "Escape" });
  expect(marksOf("m1").map(at)).toEqual([lineAt, rowAt]);
  expect(commands).toHaveLength(0);

  drag(line, 100, 100 + 3 * width);
  await waitFor(() => expect(store.getState().tasks.m1?.due_date).toBe(day(13)));
  expect(commands).toEqual([[{ type: "update_task", id: "m1", changes: [{ due_date: day(13) }] }]]);
  await waitFor(() => expect(store.getState().pending).toBe(0));

  // From the epic's row, which leaves the epic's own date alone.
  drag(marksOf("m1")[1] as HTMLElement, 100, 100 - 2 * width);
  await waitFor(() => expect(store.getState().tasks.m1?.due_date).toBe(day(11)));
  expect(store.getState().epics.e1?.target_date).toBe(day(30));
  await waitFor(() => expect(store.getState().pending).toBe(0));

  fireEvent.keyDown(onLine("Beta"), { key: "ArrowRight", shiftKey: true });
  await waitFor(() => expect(store.getState().tasks.m1?.due_date).toBe(day(18)));
  await waitFor(() => expect(store.getState().pending).toBe(0));
  expect(commands).toHaveLength(3);

  // A press that does not move it opens its task.
  drag(onLine("Beta"), 100, 100);
  expect(await screen.findByRole("button", { name: "Milestone", pressed: true })).toBeTruthy();
  expect(commands).toHaveLength(3);
});

it("adds a milestone in the epic on screen, as one task", async () => {
  const shop = project({ id: "p1", name: "Shop" });
  const launch = epic({ id: "e1", name: "Launch", project_id: "p1", target_date: day(30) });
  const { store, commands } = await setup(
    { epics: [launch], projects: [shop], tasks: [task({ epic_id: "e1", due_date: day(3) })] },
    "/roadmap?epic=e1",
  );
  fireEvent.click(screen.getByRole("button", { name: "Add milestone" }));
  const form = within(await screen.findByRole("dialog", { name: "Add a milestone" }));
  expect(form.getByRole("combobox", { name: "Project or epic" }).textContent).toBe("Shop / Launch");
  const submit = form.getByRole("button", { name: "Add milestone" }) as HTMLButtonElement;
  fireEvent.change(form.getByRole("textbox", { name: "Milestone name" }), {
    target: { value: "Public launch" },
  });
  // It needs its date.
  expect(submit.disabled).toBe(true);
  fireEvent.click(form.getByRole("button", { name: "Milestone date" }));
  fireEvent.click(await screen.findByRole("button", { name: "In a week" }));
  await waitFor(() => expect(submit.disabled).toBe(false));
  fireEvent.click(submit);
  await waitFor(() => expect(commands).toHaveLength(1));
  expect(commands[0]).toHaveLength(1);
  expect(commands[0]?.[0]).toMatchObject({
    type: "create_task",
    task: {
      title: "Public launch",
      due_date: day(7),
      milestone: true,
      project_id: "p1",
      epic_id: "e1",
    },
  });
  // On its own epic's timeline it has a row, and no line is needed.
  expect(await screen.findByRole("button", { name: /^Milestone Public launch, / })).toBeTruthy();
  expect(screen.queryByRole("list", { name: "Milestones and events" })).toBeNull();
  expect(Object.values(store.getState().tasks).filter((t) => t.milestone)).toHaveLength(1);
});

it("makes a task a milestone from its row's menu, and slides it without an end to resize", async () => {
  const launch = epic({ id: "e1", name: "Launch", target_date: day(30) });
  const files = task({ id: "t1", title: "Files", epic_id: "e1", due_date: day(9) });
  const { store } = await setup({ epics: [launch], tasks: [files] }, "/roadmap?epic=e1");
  fireEvent.contextMenu(bar("Files"));
  fireEvent.click(await screen.findByRole("menuitem", { name: "Make it a milestone" }));
  await waitFor(() => expect(store.getState().tasks.t1?.milestone).toBe(true));
  await waitFor(() => expect(store.getState().pending).toBe(0));
  const diamond = await screen.findByRole("button", { name: /^Milestone Files, / });
  expect(diamond.querySelector("[data-handle]")).toBeNull();
  fireEvent.keyDown(diamond, { key: "ArrowRight", ctrlKey: true });
  await waitFor(() => expect(store.getState().tasks.t1?.due_date).toBe(day(10)));
  // Its start is no one's: an ordinary task again, its estimate says where it starts.
  expect(loadLayout().starts.t1).toBeUndefined();
});

it("exports milestones, even with no epic scheduled, and never calendar events", async () => {
  const quarter = task({ title: "End of quarter", due_date: day(20), milestone: true });
  await setup({ tasks: [quarter] });
  expect(onLine("End of quarter")).toBeTruthy();
  fireEvent.pointerDown(screen.getByRole("button", { name: "Export image" }), { button: 0 });
  fireEvent.click(await screen.findByRole("menuitem", { name: /SVG/ }));
  await waitFor(() => expect(exported).toHaveLength(1));
  expect(exported[0]?.image.milestones).toEqual([
    { title: "End of quarter", date: day(20), done: false, row: null },
  ]);
  expect(exported[0]?.image.rows).toEqual([]);
});
