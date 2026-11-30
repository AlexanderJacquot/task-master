import { describe, expect, it } from "vitest";
import { meeting, note, noteFolder } from "../test/fixtures";
import {
  applyNoteChanges,
  entityLink,
  epicLinkMarkdown,
  type FolderNode,
  folderAndInside,
  folderOptions,
  folderPath,
  linkedIds,
  linkedTaskIds,
  linkMarkdown,
  meetingNoteHeader,
  meetingNoteTitle,
  notePlacement,
  noteSnippet,
  notesForEpic,
  notesForMeeting,
  notesForProject,
  notesForTask,
  notesInside,
  noteTitle,
  noteTree,
  projectLinkMarkdown,
  taskLinkMarkdown,
} from "./notes";

const TASK = "0192f0c6-0000-7000-8000-000000000001";
const OTHER = "0192f0c6-0000-7000-8000-000000000002";

describe("note links", () => {
  it("reads task and project links, and nothing else", () => {
    expect(entityLink(`task:${TASK}`)).toEqual({ kind: "task", id: TASK });
    expect(entityLink(`project:${OTHER}`)).toEqual({ kind: "project", id: OTHER });
    expect(entityLink("task:not-an-id")).toBeNull();
    expect(entityLink("https://example.com")).toBeNull();
    expect(entityLink(undefined)).toBeNull();
    expect(entityLink(`board:${TASK}`)).toEqual({ kind: "board", id: TASK });
    expect(entityLink(`board:${TASK}#${OTHER}`)).toEqual({
      kind: "board",
      id: TASK,
      element: OTHER,
    });
    expect(entityLink(`board:${TASK}#x`)).toBeNull();
    expect(entityLink(`task:${TASK}#${OTHER}`)).toBeNull();
    expect(linkMarkdown("board", TASK, "", OTHER)).toBe(`[Untitled board](board:${TASK}#${OTHER})`);
  });

  it("writes a task link with its brackets escaped", () => {
    expect(taskLinkMarkdown({ id: TASK, title: "Fix [urgent] bug" })).toBe(
      `[Fix \\[urgent\\] bug](task:${TASK})`,
    );
    expect(taskLinkMarkdown({ id: TASK, title: "  " })).toBe(`[Untitled task](task:${TASK})`);
  });

  it("lists the tasks a body links to, once each", () => {
    const body = `See [a](task:${TASK}), [b](task:${OTHER}) and [a again](task:${TASK}).`;
    expect(linkedTaskIds(body)).toEqual([TASK, OTHER]);
  });
});

describe("notes of a task", () => {
  it("puts attached notes first, then the ones linking to it, newest first", () => {
    const old = note({ task_id: TASK, updated_at: 1 });
    const recent = note({ task_id: TASK, updated_at: 5 });
    const linking = note({ body: `About [it](task:${TASK})`, updated_at: 9 });
    const unrelated = note({ body: `[x](task:${OTHER})` });
    const list = notesForTask([old, linking, unrelated, recent], TASK);
    expect(list.map((n) => [n.note.id, n.attached])).toEqual([
      [recent.id, true],
      [old.id, true],
      [linking.id, false],
    ]);
  });
});

describe("the notes tree", () => {
  it("orders folders and notes by rank; notes of a missing folder are loose", () => {
    const b = noteFolder({ name: "B", rank: "a2" });
    const a = noteFolder({ name: "A", rank: "a1" });
    const inA2 = note({ folder_id: a.id, rank: "a2" });
    const inA1 = note({ folder_id: a.id, rank: "a1" });
    const loose = note({ rank: "a5" });
    const orphan = note({ folder_id: "gone", rank: "a1" });
    const tree = noteTree([inA2, loose, inA1, orphan], [b, a]);
    expect(tree.folders.map((f) => f.folder.name)).toEqual(["A", "B"]);
    expect(tree.folders[0]?.notes.map((n) => n.id)).toEqual([inA1.id, inA2.id]);
    expect(tree.folders[1]?.notes).toEqual([]);
    expect(tree.loose.map((n) => n.id)).toEqual([orphan.id, loose.id]);
  });
});

describe("note edits", () => {
  it("applies changes as the core stores them", () => {
    const n = note({ title: "Old" });
    const next = applyNoteChanges(
      n,
      [{ title: "  New\n title " }, { body: "# Hi" }, { task_id: TASK }, { folder_id: null }],
      42,
    );
    expect(next).toMatchObject({ title: "New title", body: "# Hi", task_id: TASK, updated_at: 42 });
    expect(noteTitle({ title: " " })).toBe("Untitled");
  });
});

describe("dropping a dragged note", () => {
  const f = noteFolder({ id: "f", rank: "m" });
  const a = note({ id: "a", rank: "b" });
  const b = note({ id: "b", rank: "d" });
  const c = note({ id: "c", rank: "f" });
  const x = note({ id: "x", rank: "c", folder_id: "f" });
  const y = note({ id: "y", rank: "e", folder_id: "f" });
  const notes = Object.fromEntries([a, b, c, x, y].map((n) => [n.id, n]));
  const folders = { f };

  it("goes to the end of a folder dropped on, or of the top level", () => {
    expect(notePlacement(notes, folders, "a", { kind: "folder", id: "f" })).toEqual({
      folderId: "f",
      before: "e",
      after: null,
    });
    expect(notePlacement(notes, folders, "x", { kind: "folder", id: null })).toEqual({
      folderId: null,
      before: "f",
      after: null,
    });
    // Its own folder, or a folder that is gone: nothing moves.
    expect(notePlacement(notes, folders, "x", { kind: "folder", id: "f" })).toBeNull();
    expect(notePlacement(notes, folders, "a", { kind: "folder", id: "gone" })).toBeNull();
  });

  it("goes before or after a note dropped on, in that note's folder", () => {
    expect(notePlacement(notes, folders, "c", { kind: "note", id: "a", after: false })).toEqual({
      folderId: null,
      before: null,
      after: "b",
    });
    expect(notePlacement(notes, folders, "a", { kind: "note", id: "b", after: true })).toEqual({
      folderId: null,
      before: "d",
      after: "f",
    });
    expect(notePlacement(notes, folders, "a", { kind: "note", id: "x", after: true })).toEqual({
      folderId: "f",
      before: "c",
      after: "e",
    });
    expect(notePlacement(notes, folders, "y", { kind: "note", id: "c", after: true })).toEqual({
      folderId: null,
      before: "f",
      after: null,
    });
  });

  it("does nothing when it would land where it is", () => {
    expect(notePlacement(notes, folders, "a", { kind: "note", id: "a", after: true })).toBeNull();
    expect(notePlacement(notes, folders, "a", { kind: "note", id: "b", after: false })).toBeNull();
    expect(notePlacement(notes, folders, "b", { kind: "note", id: "a", after: true })).toBeNull();
    expect(notePlacement(notes, folders, "missing", { kind: "folder", id: "f" })).toBeNull();
  });
});

describe("notes of a project", () => {
  const P = "0192f0c6-0000-7000-8000-0000000000aa";
  const CHILD = "0192f0c6-0000-7000-8000-0000000000ab";
  const T = "0192f0c6-0000-7000-8000-0000000000b1";
  const U = "0192f0c6-0000-7000-8000-0000000000b2";
  const tasks = { [T]: { project_id: P }, [U]: { project_id: CHILD }, other: { project_id: null } };

  it("lists notes linking it, attached to its tasks or linking them, newest first", () => {
    const linking = note({ body: `About [the app](project:${P.toUpperCase()})`, updated_at: 5 });
    const attached = note({ task_id: T, updated_at: 9 });
    const viaTask = note({ body: `see [u](task:${U})`, updated_at: 7 });
    const unrelated = note({ task_id: "other", body: "nothing" });
    const all = [linking, attached, viaTask, unrelated];
    expect(
      notesForProject(all, tasks, new Set([P])).map((n) => [n.note.id, n.reason, n.taskId]),
    ).toEqual([
      [attached.id, "attached", T],
      [linking.id, "links-project", null],
    ]);
    // An area's page includes its projects' notes.
    expect(notesForProject(all, tasks, new Set([P, CHILD])).map((n) => n.reason)).toEqual([
      "attached",
      "links-task",
      "links-project",
    ]);
  });

  it("writes a project link with its brackets escaped", () => {
    expect(projectLinkMarkdown({ id: P, name: "App [v2]" })).toBe(`[App \\[v2\\]](project:${P})`);
  });
});

describe("note snippets", () => {
  it("reads as plain words, without link targets or markdown marks", () => {
    expect(
      noteSnippet(
        "[Budget] approved. First: [Order seeds](task:01a1fb6d-87a8-7000-8000-0000000000aa) then",
      ),
    ).toBe("Budget approved. First: Order seeds then");
    expect(noteSnippet("## Plan\n- **[seed]** list [x](task:01a1fb6d-87a8…")).toBe(
      "Plan seed list x",
    );
  });
});

describe("nested folders", () => {
  const top = noteFolder({ name: "Data", rank: "a1" });
  const mid = noteFolder({ name: "Onboarding", rank: "a1", parent_id: top.id });
  const first = noteFolder({ name: "Archive", rank: "a0", parent_id: top.id });
  const deep = noteFolder({ name: "Meeting notes", rank: "a0", parent_id: mid.id });
  const other = noteFolder({ name: "Other", rank: "a0" });
  const list = [deep, mid, other, top, first];
  const byId = Object.fromEntries(list.map((f) => [f.id, f]));
  const names = (nodes: FolderNode[] = []) => nodes.map((n) => n.folder.name);

  it("draws the tree in order at each level, with the notes inside counted", () => {
    const inDeep = note({ folder_id: deep.id });
    const tree = noteTree([inDeep, note({ folder_id: top.id })], list);
    expect(names(tree.folders)).toEqual(["Other", "Data"]);
    const data = tree.folders[1] as FolderNode;
    expect(names(data.children)).toEqual(["Archive", "Onboarding"]);
    expect(data.children[1]?.children[0]?.notes).toEqual([inDeep]);
    expect(notesInside(data)).toBe(2);
  });

  it("keeps folders with a missing parent, or in a loop, on screen once", () => {
    const orphan = noteFolder({ name: "Orphan", parent_id: "gone" });
    expect(names(noteTree([], [orphan]).folders)).toEqual(["Orphan"]);

    const x = noteFolder({ name: "X" });
    const y = noteFolder({ name: "Y", parent_id: x.id });
    const loop = [{ ...x, parent_id: y.id }, y];
    const seen: string[] = [];
    const walk = (nodes: FolderNode[]) => {
      for (const n of nodes) {
        seen.push(n.folder.name);
        walk(n.children);
      }
    };
    walk(noteTree([], loop).folders);
    expect(seen.sort()).toEqual(["X", "Y"]);
    const loopById = Object.fromEntries(loop.map((f) => [f.id, f]));
    expect(folderPath(loopById, x.id)).toBe("Y / X");
    expect(folderAndInside(loopById, x.id)).toEqual(new Set([x.id, y.id]));
  });

  it("names folders by path for menus", () => {
    expect(folderPath(byId, deep.id)).toBe("Data / Onboarding / Meeting notes");
    expect(folderOptions(byId).map((o) => [o.path, o.depth])).toEqual([
      ["Other", 0],
      ["Data", 0],
      ["Data / Archive", 1],
      ["Data / Onboarding", 1],
      ["Data / Onboarding / Meeting notes", 2],
    ]);
    expect(folderAndInside(byId, mid.id)).toEqual(new Set([mid.id, deep.id]));
  });
});

describe("epics and meetings in notes", () => {
  const E = "0192f0c6-0000-7000-8000-0000000000e1";
  const M = "0192f0c6-0000-7000-8000-0000000000d1";
  const P = "0192f0c6-0000-7000-8000-0000000000aa";

  it("links them", () => {
    expect(entityLink(`epic:${E}`)).toEqual({ kind: "epic", id: E });
    expect(entityLink(`meeting:${M}`)).toEqual({ kind: "meeting", id: M });
    expect(epicLinkMarkdown({ id: E, name: "v[2]" })).toBe(`[v\\[2\\]](epic:${E})`);
    const body = `[a](epic:${E.toUpperCase()}) [b](epic:${E}) [c](meeting:${M})`;
    expect(linkedIds(body, "epic")).toEqual([E]);
    expect(linkedIds(body, "meeting")).toEqual([M]);
  });

  it("lists an epic's notes: linking it or its meetings, on its tasks or their subtasks", () => {
    const tasks = {
      t: { epic_id: E, parent_id: null },
      sub: { epic_id: null, parent_id: "t" },
      else: { epic_id: null, parent_id: null },
    };
    const meetings = {
      [M]: { epic_id: E, deleted_at: null },
      gone: { epic_id: E, deleted_at: 1 },
    };
    const direct = note({ body: `[e](epic:${E})`, updated_at: 4 });
    const viaMeeting = note({ body: `[m](meeting:${M})`, updated_at: 3 });
    const onSubtask = note({ task_id: "sub", updated_at: 2 });
    const unrelated = note({ task_id: "else" });
    expect(
      notesForEpic([unrelated, onSubtask, viaMeeting, direct], tasks, E, meetings).map((n) => [
        n.note.id,
        n.reason,
      ]),
    ).toEqual([
      [direct.id, "links-epic"],
      [viaMeeting.id, "links-meeting"],
      [onSubtask.id, "attached"],
    ]);
    expect(notesForMeeting([direct, viaMeeting], M)).toEqual([viaMeeting]);
  });

  it("lists on a project the notes linking its epics and meetings", () => {
    const viaEpic = note({ body: `[e](epic:${E})`, updated_at: 2 });
    const viaMeeting = note({ body: `[m](meeting:${M})`, updated_at: 1 });
    const found = notesForProject(
      [viaEpic, viaMeeting],
      {},
      new Set([P]),
      { [E]: { project_id: P } },
      { [M]: { project_id: P, deleted_at: null } },
    );
    expect(found.map((n) => [n.reason, n.epicId, n.meetingId])).toEqual([
      ["links-epic", E, null],
      ["links-meeting", null, M],
    ]);
  });

  it("titles and heads a meeting's report", () => {
    const m = meeting({ title: " Kick-off ", started_at: new Date(2026, 10, 5, 10).getTime() });
    expect(meetingNoteTitle(m)).toBe("Kick-off (2026-11-05)");
    expect(meetingNoteHeader(m, { epic: { id: E, name: "Agents" } })).toBe(
      `[Kick-off](meeting:${m.id}) · [Agents](epic:${E})`,
    );
  });
});
