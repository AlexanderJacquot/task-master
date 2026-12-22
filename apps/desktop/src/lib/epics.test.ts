import { describe, expect, it } from "vitest";
import {
  canBeHome,
  epicFitsProject,
  epicFolders,
  epicRows,
  epicStats,
  epicsForProject,
  isLate,
  placesLabel,
} from "./epics";
import type { Project } from "./types";

const project = (id: string, parent_id: string | null = null, extra: Partial<Project> = {}) =>
  ({
    id,
    parent_id,
    name: id,
    color: null,
    icon: null,
    rank: "a",
    archived_at: null,
    created_at: 0,
    updated_at: 0,
    deleted_at: null,
    ...extra,
  }) as Project;

// An area "work" holding "web" and "api"; "home" on its own.
const projects: Record<string, Project> = {
  work: project("work"),
  web: project("web", "work"),
  api: project("api", "work"),
  home: project("home"),
  old: project("old", null, { archived_at: 1 }),
};

const epic = (id: string, project_id: string | null) => ({ id, project_id });

describe("epicFitsProject", () => {
  it("offers a loose epic anywhere, and any epic outside a project", () => {
    expect(epicFitsProject(epic("e", null), "web", projects)).toBe(true);
    expect(epicFitsProject(epic("e", "home"), null, projects)).toBe(true);
  });

  it("keeps a project's epic to that project", () => {
    expect(epicFitsProject(epic("e", "home"), "home", projects)).toBe(true);
    expect(epicFitsProject(epic("e", "home"), "web", projects)).toBe(false);
    expect(epicFitsProject(epic("e", "web"), "api", projects)).toBe(false);
  });

  it("offers an area's epic to its projects, and a project's epic to its area", () => {
    expect(epicFitsProject(epic("e", "work"), "web", projects)).toBe(true);
    expect(epicFitsProject(epic("e", "web"), "work", projects)).toBe(true);
    expect(epicFitsProject(epic("e", "work"), "home", projects)).toBe(false);
  });
});

describe("epicsForProject", () => {
  it("drops other projects' epics but keeps the current one", () => {
    const list = [epic("a", null), epic("b", "web"), epic("c", "home")];
    expect(epicsForProject(list, "web", projects).map((e) => e.id)).toEqual(["a", "b"]);
    expect(epicsForProject(list, "web", projects, "c").map((e) => e.id)).toEqual(["a", "b", "c"]);
  });
});

describe("epicFolders", () => {
  it("puts loose epics first and folds the rest by project in sidebar order", () => {
    const list = [
      epic("a", "home"),
      epic("b", null),
      epic("c", "web"),
      epic("d", "old"),
      epic("e", "home"),
      epic("f", "gone"),
    ];
    const { loose, folders } = epicFolders(list, projects, ["work", "web", "api", "home"]);
    expect(loose.map((e) => e.id)).toEqual(["b", "f"]);
    expect(folders.map((f) => [f.project.id, f.epics.map((e) => e.id)])).toEqual([
      ["web", ["c"]],
      ["home", ["a", "e"]],
      ["old", ["d"]],
    ]);
  });
});

describe("canBeHome", () => {
  const state = {
    epics: {
      loose: epic("loose", null),
      atWeb: epic("atWeb", "web"),
      shared: epic("shared", null),
    },
    projects: { ...projects, crew: project("crew") },
    teamIds: { shared: true, crew: true } as Record<string, true>,
  };

  it("takes any other open project of the epic's space", () => {
    expect(canBeHome("loose", "web", state)).toBe(true);
    expect(canBeHome("atWeb", "work", state)).toBe(true);
    expect(canBeHome("shared", "crew", state)).toBe(true);
  });

  it("refuses the home it has, archived and unknown projects, and the other space", () => {
    expect(canBeHome("atWeb", "web", state)).toBe(false);
    expect(canBeHome("loose", "old", state)).toBe(false);
    expect(canBeHome("loose", "gone", state)).toBe(false);
    expect(canBeHome("gone", "web", state)).toBe(false);
    expect(canBeHome("loose", "crew", state)).toBe(false);
    expect(canBeHome("shared", "web", state)).toBe(false);
  });
});

describe("epicStats", () => {
  const statuses = {
    todo: { category: "todo" as const },
    done: { category: "done" as const },
    gone: { category: "cancelled" as const },
  };
  const task = (epic_id: string | null, project_id: string | null, status_id = "todo") => ({
    epic_id,
    project_id,
    status_id,
  });

  it("counts done over non-cancelled tasks and where they are, most first", () => {
    const stats = epicStats(
      [
        task("e", "web"),
        task("e", "api", "done"),
        task("e", "api"),
        task("e", null, "done"),
        task("e", "web", "gone"),
        task(null, "web"),
        task("f", "home", "gone"),
      ],
      statuses,
    );
    expect(stats.get("e")).toEqual({
      done: 2,
      total: 4,
      places: [
        { projectId: "api", count: 2 },
        { projectId: "web", count: 1 },
        { projectId: null, count: 1 },
      ],
    });
    // Only cancelled tasks: nothing to count.
    expect(stats.has("f")).toBe(false);
  });
});

describe("isLate", () => {
  it("is an active epic past its target date", () => {
    expect(isLate({ state: "active", target_date: "2026-01-01" }, "2026-01-02")).toBe(true);
    expect(isLate({ state: "active", target_date: "2026-01-02" }, "2026-01-02")).toBe(false);
    expect(isLate({ state: "done", target_date: "2026-01-01" }, "2026-01-02")).toBe(false);
    expect(isLate({ state: "active", target_date: null }, "2026-01-02")).toBe(false);
  });
});

describe("placesLabel", () => {
  const names = { web: { name: "Web" }, api: { name: "API" } };
  const places = [
    { projectId: "web", count: 3 },
    { projectId: null, count: 1 },
  ];

  it("lists every place for an epic across projects", () => {
    expect(placesLabel({ project_id: null }, places, names)).toBe("Tasks in Web (3), Inbox (1)");
  });

  it("lists only places outside the home project", () => {
    expect(placesLabel({ project_id: "web" }, places, names)).toBe("Also in Inbox (1)");
    expect(placesLabel({ project_id: "web" }, [{ projectId: "web", count: 2 }], names)).toBe("");
  });
});

describe("epicRows", () => {
  const projects = { web: project("web"), api: project("api") };
  const e = (id: string, project_id: string | null, state: "active" | "done" | "dropped") => ({
    id,
    project_id,
    state,
  });
  const epics = [
    e("a", "api", "active"),
    e("b", null, "active"),
    e("c", "web", "active"),
    e("d", "web", "done"),
    e("f", null, "dropped"),
  ];
  const shape = (rows: ReturnType<typeof epicRows>) =>
    rows.map((r) =>
      r.kind === "group"
        ? `# ${r.project?.id ?? "across"} (${r.count})`
        : r.kind === "epic"
          ? r.epic.id
          : `finished ${r.count}${r.open ? " open" : ""}`,
    );

  it("puts epics across projects first, then each home project in order, then the fold", () => {
    expect(shape(epicRows(epics, projects, ["web", "api"], false))).toEqual([
      "# across (1)",
      "b",
      "# web (1)",
      "c",
      "# api (1)",
      "a",
      "finished 2",
    ]);
  });

  it("groups finished epics the same way when the fold is open", () => {
    expect(shape(epicRows(epics, projects, ["web", "api"], true)).slice(6)).toEqual([
      "finished 2 open",
      "# across (1)",
      "f",
      "# web (1)",
      "d",
    ]);
  });

  it("has no fold without finished epics", () => {
    expect(shape(epicRows([e("b", null, "active")], projects, [], true))).toEqual([
      "# across (1)",
      "b",
    ]);
  });
});
