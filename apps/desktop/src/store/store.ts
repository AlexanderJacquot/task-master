// Normalized store hydrated from the core's snapshot (plan, section 5).
// Writes are optimistic: apply locally, call `execute`, reconcile with the returned
// entities, roll back the touched entities on error.

import { createStore, type StoreApi } from "zustand/vanilla";
import type { Api } from "../lib/api";
import type {
  AgentSession,
  Attachment,
  Board,
  BoardComment,
  BoardContent,
  BoardElement,
  BoardFolder,
  Changed,
  Changes,
  Command,
  Comment,
  Epic,
  Meeting,
  Member,
  Note,
  NoteFolder,
  Notice,
  Project,
  Snapshot,
  Space,
  Status,
  Tag,
  Task,
  TeamInfo,
  TerminalSession,
  TimeBlock,
  TranscriptSegment,
  View,
} from "../lib/types";

type ById<T> = Record<string, T>;

export interface Entities {
  tasks: ById<Task>;
  projects: ById<Project>;
  epics: ById<Epic>;
  tags: ById<Tag>;
  /** Saved views. */
  views: ById<View>;
  /** Workflow order. */
  statuses: Status[];
  /** Files attached to live tasks. */
  attachments: ById<Attachment>;
  /** Calendar blocks of live tasks. */
  time_blocks: ById<TimeBlock>;
  /** Agent sessions of live tasks, every device's (ADR 017). */
  agent_sessions: ById<AgentSession>;
  /** Live meetings (Scribe, ADR 025). */
  meetings: ById<Meeting>;
  /** Transcript segments of the meetings opened so far (not in the snapshot). */
  transcript_segments: ById<TranscriptSegment>;
  /** Claude Code sessions run in a terminal, read from their transcripts (M21). */
  terminal_sessions: ById<TerminalSession>;
  /** Notes and their folders (ADR 032). */
  notes: ById<Note>;
  note_folders: ById<NoteFolder>;
  /** Comments on tasks (ADR 033). */
  comments: ById<Comment>;
  /** Boards and their folders (ADR 043). */
  boards: ById<Board>;
  board_folders: ById<BoardFolder>;
  /** What is on the open board (`board`); not in the snapshot. */
  board_elements: ById<BoardElement>;
  /** The comments on it. */
  board_comments: ById<BoardComment>;
}

/** The board being looked at: its elements and comments are the ones in the store. */
export interface OpenBoard {
  id: string;
  status: "loading" | "ready" | "failed";
  /** Where the next catch-up starts, in the log of the space it was read from. */
  head: number;
  team?: boolean;
  /** Tasks and notes shown on it that no space here has: private to someone. */
  unknown?: string[] | undefined;
}

/** Local edits shown before the core confirms them. */
export interface Optimistic {
  upsert?: {
    tasks?: Task[];
    projects?: Project[];
    epics?: Epic[];
    tags?: Tag[];
    views?: View[];
    statuses?: Status[];
    attachments?: Attachment[];
    time_blocks?: TimeBlock[];
    agent_sessions?: AgentSession[];
    meetings?: Meeting[];
    transcript_segments?: TranscriptSegment[];
    terminal_sessions?: TerminalSession[];
    notes?: Note[];
    note_folders?: NoteFolder[];
    comments?: Comment[];
    boards?: Board[];
    board_folders?: BoardFolder[];
    board_elements?: BoardElement[];
    board_comments?: BoardComment[];
  };
  remove?: {
    tasks?: string[];
    projects?: string[];
    epics?: string[];
    tags?: string[];
    views?: string[];
    statuses?: string[];
    attachments?: string[];
    time_blocks?: string[];
    agent_sessions?: string[];
    meetings?: string[];
    transcript_segments?: string[];
    terminal_sessions?: string[];
    notes?: string[];
    note_folders?: string[];
    comments?: string[];
    boards?: string[];
    board_folders?: string[];
    board_elements?: string[];
    board_comments?: string[];
  };
}

export interface TaskStoreState extends Entities {
  /**
   * The team space (ADR 033): its rows sit in the maps above with the personal ones;
   * `teamIds` says which are the team's. `null` without a team: the app shows nothing of it.
   */
  team: { info: TeamInfo | null; statuses: Status[] } | null;
  teamIds: Record<string, true>;
  members: ById<Member>;
  board: OpenBoard | null;
  /** Mentions and assignments by teammates, newest first (ADR 033). */
  notices: Notice[];
  /** What each running session of this device is doing now, by session id. */
  agentActivity: Record<string, string>;
  ready: boolean;
  loadError: string | null;
  /** Last failed write, shown as a toast. */
  lastError: string | null;
  pending: number;
  hydrate(): Promise<void>;
  /**
   * Runs commands as one undoable batch. Resolves to null when the core refused them.
   * `space` names where rows without a container go (ADR 033).
   */
  mutate(commands: Command[], optimistic?: Optimistic, space?: Space): Promise<Changes | null>;
  undo(): Promise<void>;
  redo(): Promise<void>;
  /** Moves a personal project to the team space (ADR 033): one undoable action. */
  shareProject(projectId: string): Promise<Changes | null>;
  /** The same for a board (ADR 043), with the projects of its cards that go along. */
  shareBoard(boardId: string, projectIds: string[]): Promise<Changes | null>;
  dismissError(): void;
  /** Starts listening for writes made elsewhere (CLI, MCP) and for agent activity. */
  connect(): Promise<() => void>;
  /** Applies entities written outside `execute` (an agent session the shell recorded). */
  record(changes: Changes | null): void;
  /** Reads a meeting's transcript; kept up to date from then on. */
  loadTranscript(meetingId: string): Promise<void>;
  /** Reads a board's elements and keeps them up to date until it closes (ADR 043). */
  openBoard(boardId: string): Promise<void>;
  closeBoard(boardId: string): void;
  /** What is on a board, open or not, after the edits on their way. Null when unreadable. */
  readBoard(boardId: string): Promise<BoardElement[] | null>;
}

export type TaskStore = StoreApi<TaskStoreState>;

type Kind =
  | "tasks"
  | "projects"
  | "epics"
  | "tags"
  | "views"
  | "statuses"
  | "attachments"
  | "time_blocks"
  | "agent_sessions"
  | "meetings"
  | "transcript_segments"
  | "terminal_sessions"
  | "notes"
  | "note_folders"
  | "comments"
  | "boards"
  | "board_folders"
  | "board_elements"
  | "board_comments";
const KINDS: Kind[] = [
  "tasks",
  "projects",
  "epics",
  "tags",
  "views",
  "statuses",
  "attachments",
  "time_blocks",
  "agent_sessions",
  "meetings",
  "transcript_segments",
  "terminal_sessions",
  "notes",
  "note_folders",
  "comments",
  "boards",
  "board_folders",
  "board_elements",
  "board_comments",
];

/** What is on the open board: kept while it is open, and only its own. */
const ON_BOARD = ["board_elements", "board_comments"] as const;
type OnBoard = (typeof ON_BOARD)[number];
const isOnBoard = (kind: string): kind is OnBoard => (ON_BOARD as readonly string[]).includes(kind);
const NOTHING_ON_BOARD: Pick<Entities, OnBoard> = { board_elements: {}, board_comments: {} };

function onBoard(content: BoardContent): Pick<Entities, OnBoard> {
  return { board_elements: byId(content.elements), board_comments: byId(content.comments) };
}

/** Statuses are kept as an array in workflow order; every other kind as a map by id. */
function mapOf(state: Entities, kind: Kind): ById<{ id: string }> {
  return kind === "statuses" ? byId(state.statuses) : { ...(state[kind] as ById<{ id: string }>) };
}

function fromMap(kind: Kind, map: ById<unknown>): Partial<Entities> {
  if (kind !== "statuses") return { [kind]: map } as Partial<Entities>;
  const list = Object.values(map as ById<Status>).sort((a, b) =>
    a.rank < b.rank ? -1 : a.rank > b.rank ? 1 : a.id < b.id ? -1 : 1,
  );
  return { statuses: list };
}

function byId<T extends { id: string }>(list: T[]): ById<T> {
  return Object.fromEntries(list.map((item) => [item.id, item]));
}

/** What a snapshot holds: transcripts load per meeting, elements and comments per board. */
type Hydrated = Omit<Entities, "transcript_segments" | OnBoard>;

function fromSnapshot(snapshot: Snapshot): Hydrated {
  return {
    tasks: byId(snapshot.tasks),
    projects: byId(snapshot.projects),
    epics: byId(snapshot.epics),
    tags: byId(snapshot.tags),
    views: byId(snapshot.views),
    statuses: snapshot.statuses,
    attachments: byId(snapshot.attachments),
    time_blocks: byId(snapshot.time_blocks),
    agent_sessions: byId(snapshot.agent_sessions),
    meetings: byId(snapshot.meetings),
    terminal_sessions: byId(snapshot.terminal_sessions ?? []),
    notes: byId(snapshot.notes ?? []),
    note_folders: byId(snapshot.note_folders ?? []),
    comments: byId(snapshot.comments ?? []),
    boards: byId(snapshot.boards ?? []),
    board_folders: byId(snapshot.board_folders ?? []),
  };
}

/** The personal snapshot's entities with the team space's added (ADR 033). */
function withTeam(
  personal: Hydrated,
  team: Snapshot | null,
  info: TeamInfo | null,
): Hydrated & Pick<TaskStoreState, "team" | "teamIds" | "members"> {
  if (!team) return { ...personal, team: null, teamIds: {}, members: {} };
  const shared = fromSnapshot(team);
  const teamIds: Record<string, true> = {};
  for (const list of [
    team.tasks,
    team.projects,
    team.epics,
    team.tags,
    team.attachments,
    team.notes ?? [],
    team.note_folders ?? [],
    team.comments ?? [],
    team.boards ?? [],
    team.board_folders ?? [],
  ]) {
    for (const item of list) teamIds[item.id] = true;
  }
  // The global statuses stay the personal workflow's: the defaults share their ids in both
  // spaces. The team projects' own columns (board steps) are added.
  const columns = team.statuses.filter((s) => s.project_id);
  return {
    ...personal,
    statuses: [...personal.statuses, ...columns].sort((a, b) =>
      a.rank < b.rank ? -1 : a.rank > b.rank ? 1 : a.id < b.id ? -1 : 1,
    ),
    tasks: { ...personal.tasks, ...shared.tasks },
    projects: { ...personal.projects, ...shared.projects },
    epics: { ...personal.epics, ...shared.epics },
    tags: { ...personal.tags, ...shared.tags },
    attachments: { ...personal.attachments, ...shared.attachments },
    notes: { ...personal.notes, ...shared.notes },
    note_folders: { ...personal.note_folders, ...shared.note_folders },
    comments: { ...personal.comments, ...shared.comments },
    boards: { ...personal.boards, ...shared.boards },
    board_folders: { ...personal.board_folders, ...shared.board_folders },
    team: { info, statuses: team.statuses },
    teamIds,
    members: byId(team.members ?? []),
  };
}

/**
 * Upserts live entities and drops deleted ones. What is on a board that is not open is
 * left out (it is read when it opens), as are those in `newer`: a later edit of theirs is
 * already shown and on its way to the core.
 */
function applyChanges(
  state: Entities & Pick<TaskStoreState, "board">,
  changes: Changes,
  newer?: ReadonlyMap<string, unknown>,
): Partial<Entities> {
  let next: Partial<Entities> = {};
  for (const kind of KINDS) {
    const all = (changes[kind] ?? []) as Array<{ id: string; deleted_at: number | null }>;
    const incoming = all.filter(
      (e) =>
        !newer?.has(e.id) &&
        (!isOnBoard(kind) || (e as BoardElement | BoardComment).board_id === state.board?.id),
    );
    if (!incoming.length) continue;
    const map = mapOf(state, kind);
    for (const entity of incoming) {
      if (entity.deleted_at === null) map[entity.id] = entity;
      else delete map[entity.id];
    }
    next = { ...next, ...fromMap(kind, map) };
  }
  return next;
}

/** What a batch holds. An empty one asks for everything. */
function held({ entities }: Changed): "elements" | "comments" | "any" {
  let holds: "elements" | "comments" | "any" = entities.length ? "elements" : "any";
  for (const { kind } of entities) {
    if (kind === "board_comment") holds = "comments";
    else if (kind !== "board_element") return "any";
  }
  return holds;
}

function readyBoard(id: string, content: BoardContent, team: boolean): OpenBoard {
  const { head, unknown_refs } = content;
  return {
    id,
    status: "ready",
    head,
    ...(team && { team }),
    ...(unknown_refs?.length && { unknown: unknown_refs }),
  };
}

function message(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

export function createTaskStore(api: Api): TaskStore {
  // Writes run one at a time, in order, so rollbacks never interleave.
  let queue: Promise<unknown> = Promise.resolve();
  const ownBatches = new Set<string>();
  // Batches of others, and what each holds: only what is on boards, comments among it or not,
  // or anything.
  const unseenBatches = new Map<string, "elements" | "comments" | "any">();
  // Meetings whose transcript was read: re-read when the data is.
  const transcripts = new Set<string>();
  // Entities with edits shown but not confirmed yet: how many, and what the core last
  // confirmed of each (undefined: nothing), which the last of them failing goes back to.
  // Earlier answers are not shown over a later edit; a failed edit leaves it to the later one.
  const unconfirmed = new Map<string, { count: number; base: unknown }>();
  // Answers recorded so far: a snapshot read while one landed may not hold it.
  let writes = 0;
  // Snapshot reads started: only the latest one is shown, and older callers wait for it.
  let hydrations = 0;
  let latest: Promise<void> = Promise.resolve();

  /** Keeps what the core confirmed of entities whose later edit is still on its way. */
  const rebase = (changes: Changes) => {
    for (const kind of KINDS) {
      for (const e of (changes[kind] ?? []) as Array<{ id: string; deleted_at: number | null }>) {
        const entry = unconfirmed.get(e.id);
        if (entry) entry.base = e.deleted_at === null ? e : undefined;
      }
    }
  };

  const store = createStore<TaskStoreState>()((set, get) => {
    const record = (changes: Changes | null) => {
      if (!changes) return;
      writes += 1;
      rebase(changes);
      if (changes.batch_id) {
        ownBatches.add(changes.batch_id);
        // Each id leaves when its event arrives; the cap only guards against lost events.
        if (ownBatches.size > 500) ownBatches.delete(ownBatches.values().next().value as string);
      }
      set((s) => {
        const next: Partial<TaskStoreState> = applyChanges(s, changes, unconfirmed);
        const teamIds = changes.team_ids ?? [];
        if (teamIds.length) {
          next.teamIds = { ...s.teamIds, ...Object.fromEntries(teamIds.map((id) => [id, true])) };
        }
        if (changes.members?.length) {
          const members = { ...s.members };
          for (const m of changes.members) {
            if (m.deleted_at === null) members[m.id] = m;
            else delete members[m.id];
          }
          next.members = members;
        }
        return next;
      });
    };

    /**
     * Once no write is in flight, matches change events against our own batches (an event
     * can arrive before or after `execute` returns) and re-reads everything if any batch
     * came from someone else. What a teammate does on a board comes often and is not in the
     * snapshot: for that the open board catches up, and nothing else is read.
     */
    const settle = () => {
      if (get().pending > 0 || unseenBatches.size === 0) return;
      let foreign = false;
      let onBoards = false;
      let comments = false;
      for (const [batch, holds] of unseenBatches) {
        if (ownBatches.delete(batch)) continue;
        if (holds === "any") foreign = true;
        else onBoards = true;
        if (holds === "comments") comments = true;
      }
      unseenBatches.clear();
      if (foreign) void get().hydrate();
      else if (onBoards) {
        // Pages that list the boards showing a task or note look again.
        set((s) => ({ boards: { ...s.boards } }));
        if (get().board) void catchUp();
        // Someone may have mentioned this member.
        if (comments) void readNotices();
      }
    };

    const readNotices = async () => {
      const read = get().team && api.teamNotices;
      const notices = read ? await read(0, 50).catch(() => []) : [];
      set({ notices });
    };

    const enqueue = <T>(work: () => Promise<T>): Promise<T> => {
      set((s) => ({ pending: s.pending + 1 }));
      const run = queue.then(work, work);
      queue = run.catch(() => undefined);
      return run.finally(() => {
        set((s) => ({ pending: s.pending - 1 }));
        settle();
      });
    };

    /** Replaces the cached segments of these meetings with the core's. */
    const readTranscripts = async (meetingIds: string[]) => {
      const read = api.transcript;
      if (!read || meetingIds.length === 0) return;
      const fetched = await Promise.all(
        meetingIds.map(async (id) => [id, await read(id)] as const),
      );
      set((s) => {
        const ids = new Set(meetingIds);
        const map: ById<TranscriptSegment> = {};
        for (const seg of Object.values(s.transcript_segments)) {
          if (!ids.has(seg.meeting_id)) map[seg.id] = seg;
        }
        for (const [, list] of fetched) for (const seg of list) map[seg.id] = seg;
        return { transcript_segments: map };
      });
    };

    /** Shows what was written to the open board elsewhere since it was last read. */
    const catchUp = () =>
      enqueue(async () => {
        const open = get().board;
        if (open?.status !== "ready" || !api.boardChanges) return;
        const team = get().teamIds[open.id] === true;
        // Shared or taken back meanwhile: the other space counts its changes apart.
        const moved = team !== (open.team === true) && api.boardElements;
        let content: BoardContent;
        try {
          content = moved ? await moved(open.id) : await api.boardChanges(open.id, open.head);
        } catch {
          // Deleted meanwhile: the page shows it is gone (it left the boards).
          return;
        }
        set((s) => {
          if (s.board?.id !== open.id) return {};
          const board = readyBoard(open.id, content, team);
          if (moved) return { board, ...onBoard(content) };
          const changes = {
            board_elements: content.elements,
            board_comments: content.comments,
          } as Changes;
          rebase(changes);
          return { board, ...applyChanges(s, changes, unconfirmed) };
        });
      });

    /**
     * Runs a move to the team space. The personal copies leave and the team's arrive under
     * the same ids, so both spaces are read again: once the write is out of the queue, as
     * an open board catches up through it.
     */
    const share = async (run: (() => Promise<Changes> | undefined) | undefined) => {
      const changes = await enqueue(async () => {
        try {
          const changes = (await run?.()) ?? null;
          if (changes?.batch_id) ownBatches.add(changes.batch_id);
          return changes;
        } catch (err) {
          set({ lastError: message(err) });
          return null;
        }
      });
      if (changes) await get().hydrate();
      return changes;
    };

    /** Reads the snapshots and shows them (the work of `hydrate`, numbered `mine`). */
    const load = async (mine: number): Promise<void> => {
      const read = () =>
        Promise.all([
          api.snapshot(),
          api.teamSnapshot
            ? api.teamSnapshot().catch((err) => {
                // Once loaded, a failure keeps the team rows shown (below). The first time,
                // the personal space still opens.
                if (get().ready) throw err;
                set({ lastError: `Could not read the team space: ${message(err)}` });
                return null;
              })
            : Promise.resolve(null),
          api.sync
            ? api.sync.status("team").then(
                (s) => s.team ?? null,
                () => null,
              )
            : Promise.resolve(null),
        ]);
      try {
        let seen = writes;
        let [snapshot, team, info] = await read();
        // An edit confirmed meanwhile may have been read before it was written: read again
        // (a few times at most, when writes keep coming).
        for (let tries = 0; writes !== seen && tries < 3; tries++) {
          seen = writes;
          [snapshot, team, info] = await read();
        }
        // A later read is on its way: it is shown instead, once it lands.
        if (mine !== hydrations) return latest;
        set({ ...withTeam(fromSnapshot(snapshot), team, info), ready: true, loadError: null });
        await readNotices();
        // Transcripts are not in the snapshot: read the open ones again.
        await readTranscripts([...transcripts]).catch(() => undefined);
        if (get().board) await catchUp();
      } catch (err) {
        // Only a first load that fails has nothing to show; later, the data shown stays.
        if (get().ready) set({ lastError: message(err) });
        else set({ loadError: message(err) });
      }
    };

    return {
      tasks: {},
      projects: {},
      epics: {},
      tags: {},
      views: {},
      statuses: [],
      attachments: {},
      time_blocks: {},
      agent_sessions: {},
      meetings: {},
      transcript_segments: {},
      terminal_sessions: {},
      notes: {},
      note_folders: {},
      team: null,
      teamIds: {},
      members: {},
      notices: [],
      comments: {},
      boards: {},
      board_folders: {},
      ...NOTHING_ON_BOARD,
      board: null,
      agentActivity: {},
      ready: false,
      loadError: null,
      lastError: null,
      pending: 0,

      hydrate() {
        const run = load(++hydrations);
        latest = run;
        return run;
      },

      mutate(commands, optimistic, space) {
        // The entities the optimistic edit touches, by kind:id.
        const touched = new Set<string>();
        /** Counts this edit out; returns what the core last confirmed of those it was last on. */
        const confirmed = () => {
          const settled = new Map<string, unknown>();
          for (const key of touched) {
            const id = key.slice(key.indexOf(":") + 1);
            const entry = unconfirmed.get(id);
            if (!entry) continue;
            entry.count -= 1;
            if (entry.count > 0) continue;
            unconfirmed.delete(id);
            settled.set(key, entry.base);
          }
          return settled;
        };
        if (optimistic) {
          set((s) => {
            let next: Partial<Entities> = {};
            for (const kind of KINDS) {
              const upserts = (optimistic.upsert?.[kind] ?? []) as Array<{ id: string }>;
              const removals =
                (optimistic.remove as Record<string, string[] | undefined>)?.[kind] ?? [];
              if (!upserts.length && !removals.length) continue;
              const map = mapOf(s, kind) as ById<unknown>;
              const touch = (id: string) => {
                if (touched.has(`${kind}:${id}`)) return;
                touched.add(`${kind}:${id}`);
                const entry = unconfirmed.get(id);
                if (entry) entry.count += 1;
                else unconfirmed.set(id, { count: 1, base: map[id] });
              };
              for (const entity of upserts) {
                touch(entity.id);
                map[entity.id] = entity;
              }
              for (const id of removals) {
                touch(id);
                delete map[id];
              }
              next = { ...next, ...fromMap(kind, map) };
            }
            // Rows written to the team space show as the team's before the core answers.
            if (space === "team") {
              // What is on a board lives where it does: not listed (as in the core).
              const ids = Object.entries(optimistic.upsert ?? {}).flatMap(([kind, list]) =>
                isOnBoard(kind) ? [] : ((list ?? []) as Array<{ id: string }>).map((e) => e.id),
              );
              if (ids.length) {
                return {
                  ...next,
                  teamIds: { ...s.teamIds, ...Object.fromEntries(ids.map((id) => [id, true])) },
                };
              }
            }
            return next;
          });
        }

        return enqueue(async () => {
          try {
            const changes = await api.execute(commands, space);
            confirmed();
            record(changes);
            return changes;
          } catch (err) {
            // Entities a later edit is still on are left to that one.
            const settled = confirmed();
            set((s) => {
              const maps: Partial<Record<Kind, ById<unknown>>> = {};
              for (const [key, value] of settled) {
                const [kind, id] = key.split(":") as [Kind, string];
                // The board it was on has closed.
                if (isOnBoard(kind)) {
                  const row = value as BoardElement | BoardComment | undefined;
                  if (row && row.board_id !== s.board?.id) continue;
                }
                const map = maps[kind] ?? (mapOf(s, kind) as ById<unknown>);
                maps[kind] = map;
                if (value === undefined) delete map[id];
                else map[id] = value;
              }
              let next: Partial<Entities> = {};
              for (const [kind, map] of Object.entries(maps) as Array<[Kind, ById<unknown>]>) {
                next = { ...next, ...fromMap(kind, map) };
              }
              return { ...next, lastError: message(err) };
            });
            return null;
          }
        });
      },

      shareProject: (projectId) => share(api.shareProject && (() => api.shareProject?.(projectId))),

      shareBoard: (boardId, projectIds) =>
        share(api.shareBoard && (() => api.shareBoard?.(boardId, projectIds))),

      undo: () =>
        enqueue(async () => {
          try {
            record(await api.undo());
          } catch (err) {
            set({ lastError: message(err) });
          }
        }),

      redo: () =>
        enqueue(async () => {
          try {
            record(await api.redo());
          } catch (err) {
            set({ lastError: message(err) });
          }
        }),

      dismissError: () => set({ lastError: null }),

      async loadTranscript(meetingId) {
        transcripts.add(meetingId);
        try {
          await readTranscripts([meetingId]);
        } catch (err) {
          set({ lastError: message(err) });
        }
      },

      openBoard(boardId) {
        set({ board: { id: boardId, status: "loading", head: 0 }, ...NOTHING_ON_BOARD });
        // Queued: edits of this board still on their way are in what is read.
        return enqueue(async () => {
          const isOpen = () => get().board?.id === boardId;
          if (!isOpen()) return;
          try {
            const content = api.boardElements
              ? await api.boardElements(boardId)
              : { elements: [], comments: [], head: 0 };
            if (!isOpen()) return;
            set({
              board: readyBoard(boardId, content, get().teamIds[boardId] === true),
              ...onBoard(content),
            });
          } catch {
            if (isOpen()) set({ board: { id: boardId, status: "failed", head: 0 } });
          }
        });
      },

      closeBoard(boardId) {
        if (get().board?.id === boardId) set({ board: null, ...NOTHING_ON_BOARD });
      },

      readBoard(boardId) {
        return enqueue(async () => {
          try {
            return (await api.boardElements?.(boardId))?.elements ?? null;
          } catch (err) {
            set({ lastError: message(err) });
            return null;
          }
        });
      },

      async connect() {
        const stopChanges = await api.onChanged((event) => {
          if (get().pending === 0 && ownBatches.delete(event.batch_id)) return;
          unseenBatches.set(event.batch_id, held(event));
          settle();
        });
        const agents = api.agents;
        if (!agents) return stopChanges;
        // Activity is live state of this device's runs, never stored in the database.
        const stopActivity = await agents.onActivity(({ session_id, activity }) => {
          set((s) => {
            const next = { ...s.agentActivity };
            if (activity === null) delete next[session_id];
            else next[session_id] = activity;
            return { agentActivity: next };
          });
        });
        try {
          const live = await agents.live();
          set((s) => {
            const next = { ...s.agentActivity };
            for (const { session_id, activity } of live) {
              if (activity !== null) next[session_id] ??= activity;
            }
            return { agentActivity: next };
          });
        } catch {
          // No live runs to show; updates still arrive through the event.
        }
        return () => {
          stopChanges();
          stopActivity();
        };
      },

      record,
    };
  });

  return store;
}
