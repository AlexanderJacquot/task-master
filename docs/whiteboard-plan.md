# Boards: an infinite whiteboard, linked to tasks, live with the team (draft plan)

Status: **accepted** 2026-11-27. W1 built 2026-11-29 (what differs from this plan: ADR 043, "As
built, W1"). Decisions recorded in ADR 043 (accepted).
Milestones W1–W9, one branch each (`w1-board-core`, …).

## 1. Goal

A **Boards** section in the sidebar where you open an infinite canvas and think visually:
draw with a pen, sketch shapes and arrows, write stickies and text, group areas in frames,
paste images, and put real **tasks** and **notes** on it. A brainstorm turns into tasks in
one step. On a team server, teammates work on the same board at once: they see each
other's cursors, drags and strokes as they happen, and every finished edit is stored and
synced like any task edit.

It must stay true to the app: every interaction under 16 ms, local-first and offline,
no network on the edit path, a personal instance that loads none of the team code.

Decided with the user (2026-11-27):

| Topic | Decision |
|---|---|
| Liveness | Finished edits are ordinary ops (stored, synced in ~0.5–4 s, undoable, offline-safe). On top, a **live layer** that is never stored: presence, cursors, selections, in-progress drags and strokes, "editing" markers. |
| Who | **Team members only** for now (boards live in the team space like team tasks). Design for later: a **browser render** of a board and **per-board share links** for people outside the team, managed from a future operator console. |
| V1 tools | Pen, highlighter, eraser; shapes and connectors; stickies and text; frames and images. |
| Tasks and notes | Live task cards; sticky → task; boards belong to a project, epic or task; note cards. |
| Extras in the first release | Export PNG/SVG/PDF; comments on elements; MCP tools for agents; templates. |
| Engine | **In-house Canvas 2D**, in a pure TypeScript module with no Tauri or store imports, so a browser build can reuse it. |
| Input | Mouse, trackpad and **pen with pressure** (Pointer Events). Touch on a later iPad build comes from the same code. |
| Navigation | A **Boards** section like Notes (one-level folders, personal and team), plus boards listed on their project, epic or task, the command palette and search. |

Not in this plan (later, see section 13): browser guests and share links, private boards
inside a team, real-time co-typing in one sticky, an iPad layout, presentation mode with
transitions, voting/timers, board activity history.

## 2. Architecture at a glance

```
crates/core/src/boards/          entities, commands, validation, repairs, FTS, templates
  mod.rs  model.rs  commands.rs  query.rs  repair.rs  templates.rs  templates/*.json
crates/core/migrations/0025_boards.sql      (one schema bump for the whole plan)
crates/server/src/live.rs        live relay: POST frames up, SSE down, memory only (W6)
crates/mcp/src/boards.rs         MCP tools (W9)
apps/desktop/src-tauri/src/live.rs   shell side of the relay (W6)
apps/desktop/src/features/boards/
  engine/        pure TS: camera, scene, spatial index, painter (Canvas + SVG), tools,
                 hit testing, ink, connectors, text layout, codecs. No React, no Tauri.
  BoardPage.tsx  lazy route /board/$boardId: canvas host, toolbar, panels
  source.ts      BoardSource interface + Tauri implementation
  live.ts        live layer client (lazy, team mode only)
  ...            sidebar tree, dialogs, comments panel, export menu
```

Three kinds of data, kept apart on purpose:

| Kind | Examples | Where it lives | Path |
|---|---|---|---|
| **Durable** | a board, a sticky's text, a stroke once drawn, a frame's position | SQLite rows, `ops` | `core::execute`, sync (ADR 015/033) |
| **Live** (team only) | cursor, selection, a drag in progress, a stroke being drawn, "Bob is editing" | server memory, a few seconds | live relay (W6), never stored |
| **Local** | camera position per board, tool settings, last colour | `localStorage` | none |

A gesture writes **one batch on release**: a drag of 40 elements is one `execute` with 40
row changes; a stroke is one row written when the pen lifts; a sticky's text is saved on
blur or after 600 ms without typing. Nothing per pointer move ever becomes an op.

## 3. Data model (core, migration 25)

All schema for the whole plan goes into **one migration** so the server and desktops
update together once (ADR 015: clients push only with the same schema). Commands for later
milestones arrive with those milestones; their columns simply stay unused until then.

```sql
CREATE TABLE board_folders (
  id TEXT PRIMARY KEY, name TEXT NOT NULL, rank TEXT NOT NULL,
  parent_id TEXT REFERENCES board_folders(id),   -- folders nest, like note folders (ADR 042)
  created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL, deleted_at INTEGER
);

CREATE TABLE boards (
  id TEXT PRIMARY KEY,                 -- UUIDv7
  title TEXT NOT NULL,                 -- blank = "Untitled board"
  folder_id TEXT REFERENCES board_folders(id),
  project_id TEXT, epic_id TEXT, task_id TEXT,   -- at most one owner; no FK (ADR 033 rule:
                                       -- a personal board may name a team row)
  background TEXT NOT NULL DEFAULT 'dots',       -- dots | grid | none
  is_template INTEGER NOT NULL DEFAULT 0,
  rank TEXT NOT NULL,
  created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL, deleted_at INTEGER,
  CHECK ((project_id IS NOT NULL) + (epic_id IS NOT NULL) + (task_id IS NOT NULL) <= 1)
);

CREATE TABLE board_elements (
  id TEXT PRIMARY KEY,                 -- client-generated UUIDv7
  board_id TEXT NOT NULL REFERENCES boards(id),
  kind TEXT NOT NULL,                  -- stroke | shape | sticky | text | frame | image
                                       -- | connector | task | note
  rank TEXT NOT NULL,                  -- z-order (fractional; ties by id)
  frame_id TEXT,                       -- the frame it sits in (frames do not nest)
  x REAL NOT NULL, y REAL NOT NULL,    -- world units; top-left of the bounding box
  w REAL NOT NULL, h REAL NOT NULL,
  rotation REAL NOT NULL DEFAULT 0,    -- radians
  shape TEXT,                          -- rect | round | ellipse | diamond | triangle | line
  stroke_color TEXT, fill_color TEXT,  -- palette keys (theme-aware), or #rrggbb
  stroke_width REAL,
  font_size REAL, text_align TEXT,
  style TEXT,                          -- JSON for rarely edited extras (dash, opacity,
                                       -- arrowheads, connector path kind, bold, ...)
  text TEXT,                           -- sticky / text / shape label / frame name
  points TEXT,                         -- stroke: encoded centerline (section 5.4)
  ref_id TEXT,                         -- task, note or attachment id (task / note / image)
  from_id TEXT, from_anchor TEXT,      -- connector ends: element + anchor, or NULL and a
  to_id TEXT, to_anchor TEXT,          -- free point kept in `points`
  locked INTEGER NOT NULL DEFAULT 0,
  author_id TEXT,                      -- who created it (team), for "added by"
  created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL, deleted_at INTEGER
);
CREATE INDEX board_elements_board ON board_elements(board_id);
CREATE INDEX board_elements_ref ON board_elements(ref_id) WHERE ref_id IS NOT NULL;

CREATE TABLE board_comments (
  id TEXT PRIMARY KEY, board_id TEXT NOT NULL REFERENCES boards(id),
  element_id TEXT,                     -- pinned to an element, or to a point (x, y)
  x REAL, y REAL,
  parent_id TEXT,                      -- NULL = thread root; replies point at the root
  body TEXT NOT NULL, author_id TEXT,
  resolved_at INTEGER,                 -- on the root only
  created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL, deleted_at INTEGER
);
CREATE INDEX board_comments_board ON board_comments(board_id);

-- Search: board titles, and the text of stickies, text, shapes and frames.
CREATE VIRTUAL TABLE board_fts USING fts5(board_id UNINDEXED, element_id UNINDEXED, text);
-- kept by triggers on boards and board_elements, like notes_fts

-- Images on boards are attachments: `attachments` gains `board_id`, and the owner CHECK
-- becomes exactly one of task, meeting, note or board (table rebuild, as in 0015/0019).
```

**Why columns and not one JSON blob per element.** Merge is latest-edit-wins **per field**
(ADR 015). With separate columns, one teammate moving a sticky while another recolours it
keeps both edits. Only rarely touched extras share the `style` JSON.

**Commands** (in `Command`, through `execute`, with ops and inverses like everything else):

- `CreateBoardFolder`, `UpdateBoardFolder { Name, ParentId, Rank }`, `DeleteBoardFolder`
  (its boards and subfolders move up one level, one batch).
- `CreateBoard`, `UpdateBoard { Title, FolderId, Owner, Background, IsTemplate, Rank }`,
  `DeleteBoard` (one op on the board: its elements and comments are hidden by the read,
  not deleted one by one, so deleting a 5,000-element board is one op and one undo).
- `CreateBoardFromTemplate { template, board }` (W9): fresh ids, one batch.
- `AddBoardElements { board_id, elements }`, `UpdateBoardElements { board_id, changes:
  Vec<(Id, Vec<ElementChange>)> }`, `DeleteBoardElements { board_id, ids }`: always
  batched, because almost every gesture touches several elements.
- `CreateBoardComment`, `UpdateBoardComment { Body, Resolved }`, `DeleteBoardComment` (W7;
  in a team space only the author edits or deletes, as with task comments).

**Validation in the core.** Title ≤ 300 characters; `text` ≤ 10,000; `points` ≤ 64 KB
encoded (the UI splits longer strokes); coordinates finite and within ±10⁷; at most
20,000 live elements per board (the UI warns from 10,000); `kind`-specific fields only on
their kind; a `frame_id` must name a live frame on the same board; connector ends must be
on the same board; `ref_id` must name a live task, note or the board's attachment.

**Reads.** Boards and folders are small and go in the `snapshot`. **Elements do not**: a
board with thousands of strokes would slow every start (target under 1 s). New IPC reads:

- `board_elements(board_id)` → all live elements and comments of one board, loaded when it
  opens (target: 5,000 elements in under 150 ms end to end).
- `board_changes(board_id, after_seq)` → elements and comments whose rows were written by
  ops after `after_seq` (joined on `ops.entity_id`), plus the new head. The open board
  catches up with this after a pull, instead of reloading everything.
- `search` gains a Boards group from `board_fts` (title matches first, then element text
  with a snippet; opening one centres the board on the element).

`Changes` (returned by `execute`) gains `boards`, `board_folders`, `board_elements` and
`board_comments`, so writes stay optimistic and reconciled like the rest of the store.

**Spaces (ADR 033).** A board lives in one space; its elements, comments and images follow
it. A **team board may only reference team rows** (task cards, note cards, owner); a
**personal board may reference team rows** (`execute_linked`), never the reverse. The core
refuses the rest. A card whose task the reader cannot see renders as "private task".

**Repairs after a merge** (added to ADR 015's table; in the team space the server repairs,
clients do not push repairs):

| Merged state | Repair |
|---|---|
| Live element on a deleted board | None: hidden by the read (the board's delete wins). Undo of the delete brings everything back. |
| Element in a deleted frame | `frame_id` cleared: the element stays where it is, nothing lost. |
| Element whose frame moved to another board, or a frame inside a frame | `frame_id` cleared. |
| Connector whose end element is deleted | The end becomes a free point at the end's last position (connector kept). |
| Task / note card whose task or note is deleted | None: drawn as a "deleted" placeholder with Remove and Restore. |
| Image whose attachment is deleted | None: drawn as a "missing image" placeholder. |
| Board owner (project, epic or task) deleted | Owner cleared; the board stays in its folder. |
| Two elements with the same rank | Ordered by id (as everywhere). |

**Export, import, backups.** The JSON export and import (ADR 007) and the dump include the
four tables; board images are attachments, already covered by backups and export folders.

## 4. The board page and the UI

- **Sidebar**: a Boards section under Notes, same behaviour: folders that nest, + for a new
  board, ⋯/right-click to move, rename, duplicate, save as template, delete; drag a board
  onto a folder. In team mode, Team boards under the team section (`space="team"`).
- **Project, epic and task pages** list their boards ("Boards" section, like their notes)
  with "New board", which writes one owned by that item.
- **Palette**: "Boards" group (open by title, search by content), "New board", "New board
  from template…".
- **`/board/$boardId`**: a lazy route (`React.lazy`), so the engine is loaded only when a
  board is opened. Layout: the canvas fills the page; a floating tool bar on the left; a
  context bar above the selection (colour, width, font size, align, z-order, lock, make
  tasks…); bottom right: zoom, fit, minimap toggle; top right: presence avatars (team),
  comments, frames list, export, ⋯ menu. A side panel (hidden by default) holds Frames,
  Comments and "Add task / note" search, like the Lineage side panel.
- **Markdown links**: `[text](board:<id>)` and `[text](board:<id>#<element id>)` render as
  chips in notes, descriptions and comments; `[[` search offers boards. Opening a link to
  an element centres and selects it.

## 5. The engine (W2–W3)

### 5.1 Shape of the module

`features/boards/engine/` is plain TypeScript with no React, Tauri, Zustand or DOM-global
imports apart from the canvas it is given (a biome `noRestrictedImports` rule enforces
it). It takes a `BoardSource`:

```ts
interface BoardSource {
  load(boardId): Promise<{ elements; comments; head }>;
  changes(boardId, afterSeq): Promise<{ elements; comments; head }>;
  execute(commands): Promise<Changes>;          // optimistic in the caller
  resolveTask(id): TaskCardData | "private" | "deleted";
  resolveNote(id): NoteCardData | "private" | "deleted";
  imageUrl(attachmentId): string;
  live?: LiveChannel;                           // team boards only
}
```

The desktop implements it over IPC and the store. A browser build for guests (later) will
implement it over HTTP against the server, with the same engine. This is the main thing
that keeps the future browser render cheap.

### 5.2 Rendering

- **Canvas 2D, three layers**, each a `<canvas>` sized to the viewport × devicePixelRatio:
  1. *background*: dots or grid drawn for the visible area only, each frame it changes
     (never a CSS repeating gradient: docs/rendering-performance.md rule 1);
  2. *scene*: the elements, redrawn when the camera or the elements change;
  3. *interaction*: selection, handles, guides, the stroke being drawn, teammates'
     cursors, drags and strokes; redrawn on `requestAnimationFrame` only while something
     moves.
- **DOM only for the element being edited** (a `contenteditable` text box placed exactly
  over the sticky or text) and for menus. An off-screen, accessible list (role list,
  names, Tab order) for keyboard and screen-reader users holds the frames and the elements
  in the viewport only, never the whole board, and is virtualized past 100 rows (CLAUDE.md).
- **Culling and hit testing** through an in-house spatial index (a uniform grid of
  512-unit cells keyed by `"cx,cy"`; R-tree only if measurements ask for it). Only
  elements intersecting the viewport are drawn.
- **Caching**: each stroke's outline is built once into a `Path2D`; text layout (wrapping,
  auto-shrink in stickies) is cached per element and font size; while panning, the scene
  layer is translated as a bitmap and redrawn when the motion pauses.
- **Level of detail**: below 30 % zoom, text under 5 screen px is drawn as grey bars,
  task cards as coloured blocks, strokes with their simplified path; images use a
  downscaled `ImageBitmap` matching the zoom.
- **Fonts**: the bundled Inter (already shipped), measured with `measureText`.
- **Theme**: colours are palette keys resolved per theme (clean, parchment, dark), so a
  board reads well in every theme; an exported image uses the light palette.

### 5.3 Tools

| Tool (key) | Behaviour |
|---|---|
| Select (V) | Click, Shift-click, marquee; move, resize (Shift keeps ratio), rotate; Alt-drag duplicates; arrows nudge (Shift ×10); snapping to grid and smart guides to other elements' edges and centres. |
| Hand (H, or Space-drag, middle button) | Pan. Wheel/trackpad scrolls; Ctrl/⌘+wheel and pinch zoom around the pointer (10 %–400 %). Shift+1 fits all, Shift+2 fits the selection. |
| Pen (P) / Highlighter (M) | Freehand with pressure from a pen (width varies), smoothed; highlighter is translucent and wide. Colours and widths in the context bar. |
| Eraser (E) | Removes whole strokes it touches (one batch on release). A pixel eraser is rejected: it splits strokes into many rows. |
| Shapes (R, O, D, L) | Rectangle, rounded, ellipse, diamond, triangle, line; label text inside on double-click. |
| Connector (C) | From an element's anchor (top, right, bottom, left, centre) to another's or a free point; straight, elbow or curved; arrowheads; a label. Stays attached when either end moves. |
| Sticky (S) | Click to place (default size), type at once; Tab writes the next sticky beside it; auto-shrinks text to fit; colours. |
| Text (T) | Free text box; size, bold, alignment. |
| Frame (F) | Draw an area; elements inside belong to it, move with it, and export with it. Named; listed in the Frames panel; ←/→ go from frame to frame. |
| Image | Paste, drop or pick a file: stored as a board attachment (ADR 011 path, 50 MB limit). |
| Task / Note | Search and drop, or drag from the sidebar, a list or the board view (section 6). |
| Comment (K) | Pin a comment to an element or a point (W7). |

Also: copy, cut, paste within and across boards (an internal JSON format on the clipboard,
with plain text as a fallback; pasted text becomes stickies, one per line, on request);
bring forward / to front / backward / to back (new fractional ranks); align and
distribute; lock; select all; Delete. Shortcuts register in `lib/keymap.ts` and show in the
shortcuts help. Tool keys are active **only on the board route and never while editing
text**; they avoid the app's global keys (`N` for the add line, and `G` that starts the
`G I`/`G T`/… chords), so none of the letters above collide.

**Front-end write path.** The open board's elements and comments live in a `board` slice of
the store (`{ boardId, elements, comments, head }`), filled by `board_elements` when a board
opens and emptied when it closes. Board writes are built in `src/store/actions.ts` like
every other write: the command and the optimistic element together, client ids and ranks,
reconciled with the `board_elements` in `Changes`. A `Changes` (from an undo, a redo or a
pull) for a board that is not open is dropped; that board is read fresh when opened.

**Undo** uses the app's existing undo (one gesture = one batch = one undo step). In a team
space it is guarded already: undo never overwrites a teammate's later edit (ADR 033).

### 5.4 Ink

- Pointer Events with `getCoalescedEvents()` for full pen resolution; `pressure` when the
  device reports it (Windows Ink, macOS tablets; WebKitGTK reports it on most Wacom
  setups). Mouse strokes get a constant width.
- While drawing, points go to the interaction layer each frame; on lift, the stroke is
  simplified (Ramer–Douglas–Peucker, 0.5 world units), stored, and moved to the scene.
- **Storage**: centerline points **normalized to the element's box** (0..1 of `w` and `h`,
  quantized to 1/4096), pressure to 8 bits, delta-encoded as zig-zag varints, base64 in
  `points`. The pen width is `stroke_width`, scaled at render. So moving, resizing and
  rotating a stroke write only `x, y, w, h, rotation`: `points` is written once, when the
  stroke is drawn, and never sits in a later op's patch or inverse. A typical stroke takes
  100–600 bytes. Strokes over 4,000 points are split into several elements. (Connectors keep
  free end points in `points` too, as two normalized points.)
- The outline (variable width from pressure, round caps) is computed at render time by an
  in-house function (~200 lines, unit tested) and cached as a `Path2D`.

### 5.5 Performance budgets (acceptance criteria for W2, W3, W5)

| Measure | Budget |
|---|---|
| Pan and zoom, 5,000 elements (2,000 strokes, 2,000 stickies, 1,000 others) | 60 fps on macOS and Windows; ≤ 33 ms/frame on the AppImage CPU path |
| Drag 50 elements | same as pan |
| Pen: pointer to ink on screen | within the next frame |
| Open a 5,000-element board | < 300 ms to first paint |
| App start with 50 boards of 5,000 elements each | unchanged (elements are not in the snapshot) |
| Bundle | the board route loads lazily; the main bundle grows by < 10 KB gzipped, for all of W1 to W9 (5 KB until W4; ADR 043) |

`scripts/paint-bench` gains a board page (a 5,000-element scene panned and a stroke drawn
every frame), run against the release AppImage at the end of W2, W3 and W6. Measure
early: the first task of W2 is a throw-away spike rendering 5,000 synthetic elements on
the AppImage, so the layering and caching choices above are confirmed before the tools
are built on them.

## 6. Tasks and notes on the board (W4)

- **Live task cards** (`kind = task`, `ref_id = task id`). Drawn from the normalized store,
  which already holds every task, so a card changes the moment the task changes anywhere
  (status, title, assignee, due date, priority, project colour). Double-click opens the
  task's side panel; the context bar has status and assignee pickers that write the task
  itself. Add them by dragging a task from the sidebar, a list, the board view or the
  Lineage panel onto the canvas (a dnd-kit droppable around the canvas that converts the
  drop point to world coordinates), from the "Add task" search in the side panel, or with
  "New task card" (creates the task in the board's owner project, or Inbox).
- **Sticky → task**: select one or many stickies, "Make tasks" → a small dialog (project,
  epic, status, tags; defaults from the board's owner). One batch: `CreateTask` for each
  (first line → title, the rest → description) and `UpdateBoardElements` turning each
  sticky into a task card in place (`kind`, `ref_id`). One undo puts the stickies back.
- **Boards on projects, epics and tasks**: the board's owner (section 3), shown on those
  pages and as a chip in the board's header.
- **Note cards** (`kind = note`): the note's title and the first lines of its body; opens
  the note; "links here" on the note's page lists boards that hold a card for it.
- A connector between two task cards stays a drawing in v1. Turning it into a
  dependency ("this waits on that") is listed under Later.

## 7. Team boards and sync (W5)

Most of this comes free: boards are ordinary entities in the team space, synced by the
existing worker, merged per field, repaired by the server.

- Creating a board under Team boards, or sharing a personal board, puts it in the team
  space. **Share to team moves the board** like `share_project` (ADR 033): its rows, elements,
  comments and images are written to the team space under the same ids and the personal
  rows are soft-deleted, because `Spaces` resolves an id to its one live row. Its task cards
  must point at team tasks, so the dialog offers to share those tasks' project too, or
  turns cards for personal tasks into stickies with the task's title.
- **Sharing a project takes its boards along**: boards owned by the project, its epics or
  its tasks move with it (as the notes attached to its tasks do), so nothing a project owns
  stays behind in the personal space.
- **Faster settle for boards**: the sync worker pushes 2 s after the last edit (`SETTLE`
  in `server_sync.rs`). While a team board is open, edits to it push after 300 ms. With
  the SSE head and an immediate pull on the other side, a teammate's finished edit lands
  in about 0.5–1 s.
- The open board catches up through `board_changes(board_id, after_seq)` when a pull
  touched it (`StoreChanged` names the boards), so it never reloads whole.
- Text on one sticky stays **latest edit wins**; the live layer (W6) shows "Bob is editing"
  so two people rarely type in the same sticky. The losing text stays in `ops`.

## 8. The live layer (W6)

(Built 2026-11-30; what differs from this section: ADR 043, "As built, W6".)

Ephemeral and team-only. Never written to SQLite, never in the op log, gone when the
server restarts. Its absence (offline, older server) only removes cursors and ghosts:
boards still work through ops.

**Transport without a new dependency**: frames go **up as small POSTs** and come **down
as SSE**, reusing what the server and client already do (axum, SSE `/team/events`, ureq).

- `POST /team/live/{board_id}`: a batch of frames from one device, ≤ 8 KB, at most 15 per
  second per device (the server answers 429 beyond, the shell coalesces before that).
- `GET /team/live/{board_id}/events`: SSE stream of the other members' frames on that board,
  plus a `roster` event on join/leave. Members only (same check as `/team/sync/*`).
- Server: per board, a `tokio::sync::broadcast` channel and a roster with last-seen times,
  created on the first join and dropped 60 s after the last viewer leaves. Nothing stored.

**Frames** (JSON, compact keys):

| Frame | Content | Rate |
|---|---|---|
| `hello` / `bye` | user, colour, viewport rectangle | on open/close, heartbeat every 5 s |
| `cursor` | world point, tool | coalesced to ≤ 15 Hz |
| `select` | element ids | on change |
| `ghost` | element ids → transient `x, y, w, h, rotation` during a drag/resize | ≤ 15 Hz |
| `ink` | stroke id, points added since the last frame, colour, width | ≤ 15 Hz |
| `editing` | element id, or none | on change |
| `settle` | element ids just written by an op | on release |
| `laser` | points (fade after 1 s) | ≤ 15 Hz |
| `follow` | "follow me": the sender's camera | ≤ 5 Hz while on |

The receiver interpolates cursors and ghosts between frames (so 15 Hz looks smooth),
keeps a ghost at its settled position until the real op arrives (or 8 s), and draws all
of it on the interaction layer. Presence avatars show who is on the board; clicking one
jumps to their view; "Follow" keeps following their camera.

**Shell side**: the webview does not talk to the server (CSP, token stays in the shell).
New IPC: `live_join(board_id)`, `live_send(frames)`, `live_leave(board_id)`, and a
`live://frame` event to the UI. The shell keeps one keep-alive HTTP connection per server
for the POSTs and one SSE reader per open board, and drops frames rather than queueing them
when the network is slow (only the latest cursor and ghost matter).

**Cost estimate**: five people on one board, all moving: about 75 small POSTs per second
into the server, 300 SSE frames out; well within one axum process. Measured in W6 with
the server's test harness (a fake client per member).

If POST + SSE latency turns out too high (target: a teammate's cursor within 150 ms on a
normal connection), the fallback is a WebSocket on the same routes (axum's `ws` feature on
the server, a client in the shell): a new dependency, proposed then with an ADR.

## 9. Comments on boards (W7)

- A comment pin (K) on an element or a point; threads (root + replies), Resolve/Reopen,
  edit and delete your own. Pins are drawn on the interaction layer, follow their element,
  and hide when resolved (a toggle shows them).
- The Comments side panel lists threads (open first), click to jump. `@mentions` with the
  existing member picker (`components/MentionMenu.tsx`).
- Notices: mentions in board comments and replies in threads you started appear in "For
  you" (`Notice.board_id`, `element_id`), counted in the sidebar like task notices.
- Personal boards allow comments too (as annotations to yourself); mentions there are only
  highlighted, as in personal notes.

## 10. Export, templates, MCP (W8–W9)

**Export (W8).** Board, frame or selection, as PNG, SVG or PDF, from the ⋯ menu.

- The engine draws through a `Painter` interface with two backends: Canvas 2D (screen,
  and PNG at 1×/2×/4× via an offscreen canvas) and an SVG string builder (SVG export). The
  same drawing code makes both, so an export always matches the screen.
- Images are embedded (data URIs); text uses Inter by name with the bundled font embedded
  in the SVG's `@font-face` when "Embed fonts" is ticked.
- **PDF**: SVG → PDF in the shell. This needs a crate (`svg2pdf` with `usvg`, the same
  family as the `resvg` the server already uses): **a new desktop dependency, to propose**
  with W8. Without it, PDF waits; PNG and SVG do not.
- `save_image` accepts `.pdf` once that lands; otherwise unchanged.

**Templates (W9).** Built-in templates ship as JSON in `crates/core/src/boards/templates/`
(Retrospective, Kanban sketch, Mind map, User story map, Weekly plan, Brainstorm with
voting dots), instantiated by `CreateBoardFromTemplate` with fresh ids and snapshot tests.
"Save as template" copies a board and sets `is_template`; templates sync in their space
(team templates for the team). "New board" opens a small picker: Blank, then templates.

**MCP (W9).** In `crates/mcp/src/boards.rs`, through the same `Backend`:

- `list_boards`, `get_board` (frames, stickies and text with positions, task and note cards,
  connectors as edges; strokes summarised as count and bounding boxes, not points),
  `create_board` (optionally from a template), `add_board_elements` (stickies, text,
  shapes, frames, task cards, note cards, connectors; without coordinates they are laid
  out in a grid inside the named frame or to the right of the content),
  `update_board_elements`, `delete_board_elements`, `make_tasks_from_stickies`.
- Permissions as for notes: creating a board is always allowed; editing or deleting the
  user's boards follows Settings → Agents ("Let agents edit my tasks"). The MCP tools have
  no `space` parameter yet (ADR 033's T5 left team-space MCP tools undone); the board tools
  work on personal boards first and gain `space` together with the other tools when that
  is done.

## 11. Designed for later: browser render and share links

Built as ADR 046 (2026-12-02), with the departures it lists.

Not built now, but nothing in W1–W9 may block it:

1. **Engine without the app** (5.1): a separate Vite entry can bundle the engine and a
   small page into static files the server serves at `/b/{board_id}`.
2. **Server as the guest's backend**: guests are thin clients (no replication). A
   `BoardSource` over HTTP calls a board-scoped API (`GET /api/v1/boards/{id}`,
   `POST …/execute`) that runs commands through `core::execute` on the team space, so a
   guest's edit becomes ops that reach every member like any edit (ADR 015's "API clients
   run Commands on the server").
3. **Share links as board-scoped tokens** in `server.sqlite`: `scope board:<id>:view|edit`,
   expiry, revocable, created from the future operator console. The server checks that
   every command in a guest's batch names only that board's rows, and serves referenced
   tasks and notes as read-only card data, nothing else of the team space. This avoids
   per-row permissions in replication, which ADR 033 rejected.
4. **Live layer for guests**: the same `/team/live/{board_id}` routes, accepting a
   board-scoped token. Guests show with a "guest" badge.
5. **Private boards for some members** would need per-row permissions in the replicated
   team log. If wanted later, the cleanest route is a board living in its own small space
   (its own log), shared to chosen members, which the `Spaces` layer can grow into.

## 12. Milestones

Each ships with core tests on in-memory SQLite, engine unit tests (pure functions, a
recording `Painter` in place of a canvas), component tests in jsdom where useful, and the
full check list (`cargo clippy -- -D warnings`, `cargo test`, `pnpm biome check`,
`pnpm test`). "Done when" is the acceptance bar.

| # | Branch | Scope | Done when |
|---|---|---|---|
| W1 | `w1-board-core` | Migration 25 (all tables, attachments `board_id`), board/folder/element commands, validation, `Changes`, `board_elements` and `board_changes` reads, FTS and search group, spaces routing and reference rules, repairs, export/import/dump, bindings. | Tests cover every command, undo/redo of batches, merge of concurrent element edits per field, each repair, space rules, a 5,000-element `board_elements` under 50 ms in the core. |
| W2 | `w2-board-canvas` | Rendering spike on the AppImage first. Engine: camera, layers, spatial index, painter, select/move/resize/rotate, snapping, stickies, text, shapes, frames, z-order, clipboard, keyboard, accessible list. Boards sidebar section with folders, lazy `/board/$boardId`, palette entries. | A board with stickies, text, shapes and frames is usable end to end, single user; budgets of 5.5 met for these kinds; paint-bench on the AppImage recorded in `docs/rendering-performance.md`. |
| W3 | `w3-board-ink` | Pen and highlighter with pressure, eraser, stroke codec, outline renderer, connectors (anchors, routing, labels), images (paste/drop/pick as board attachments, downscaled bitmaps). | All V1 tools work; 2,000 strokes within budget; codec round-trip and outline tests; pen tested on Windows and macOS. |
| W4 | `w4-board-links` | Live task cards (drag in from sidebar/list/board/Lineage, search, new task card), sticky → task, note cards, board owner and the Boards sections on project/epic/task pages, `board:` links and `[[` search. | A brainstorm becomes tasks in one undoable step; cards follow task edits made elsewhere instantly. |
| W5 | `w5-board-team` | Team boards and Team boards in the sidebar, share a board, 300 ms push for an open team board, `board_changes` catch-up, private/deleted card placeholders, server repairs for board rows. | Two desktops on a team server edit one board; finished edits land within ~1 s; concurrent move + recolour both survive; a personal instance loads none of it. |
| W6 | `w6-board-live` | Server relay (`live.rs`, membership, rate limit, roster, no storage), shell `live_*` IPC, UI live layer: presence, cursors, selections, ghosts, live ink, editing markers, laser, follow. | Five simulated members on one board within the server's limits; cursor latency measured (< 150 ms target); killing the server drops only the live layer. |
| W7 | `w7-board-comments` | Board comments, threads, resolve, pins, side panel, mentions, notices. | Mentioning a teammate on a board shows in their "For you"; resolved threads hide. |
| W8 | `w8-board-export` | `Painter` SVG backend, PNG/SVG export of board/frame/selection; PDF after the `svg2pdf` proposal is accepted. | Exports match the screen (snapshot tests on the SVG of a fixture board). |
| W9 | `w9-board-templates-mcp` | Built-in templates (snapshot tests), save as template, template picker; MCP board tools with permissions and space. | An agent can read a board and add a frame of stickies and task cards a user then sees. |

W1 is the only milestone that changes the schema. W2–W4 need no server change. W6 is the
only one that adds server routes.

**Schema 25 and releases.** Releases are `vX.Y.Z` tags on `main`. If W1 merged to `main`
alone, the next hotfix tag would ship schema 25 with no board UI and force every server to
update for nothing. So W1–W3 stay on stacked branches (as T1–T5 did) and merge to `main`
together once a usable single-user board exists; hotfixes before that are tagged from a
`main` that does not have them.

## 13. Risks and mitigations

| Risk | Mitigation |
|---|---|
| The op log grows fast on busy boards, and a new teammate pulls all of it (op compaction is still deferred, ADR 015/033). | One op per gesture, never per move; strokes simplified and compact; text saved on pause. Estimate: a two-hour workshop of five people ≈ 5,000 ops ≈ 3 MB. Compaction moves up in "Later" and should be scheduled before boards are used heavily. |
| WebKitGTK on the AppImage paints canvas on the CPU. | The W2 spike measures first; three layers, culling, cached paths and LOD; paint-bench at W2, W3, W6. |
| Pen pressure varies across WebKitGTK setups. | Constant width fallback; tested on the Linux laptop in W3. |
| Two people typing in one sticky: one text loses. | Live "editing" marker (W6); the losing text stays in `ops`; a CRDT stays rejected (ADR 015). |
| Schema 25 needs the server and every team desktop updated together. | One migration for the whole plan; release notes say so, as for schema 18–24. |
| PDF needs a new dependency. | Proposed separately in W8; PNG and SVG do not wait on it. |
| Scope: this is the largest feature since sync. | Milestones are usable on their own: after W3 a single-user whiteboard ships; W4 makes it useful with tasks; team and live come after. |

## 14. Later

- Browser render and board share links for guests (section 11), from the operator console.
- Private team boards (a board in its own space).
- A connector between task cards as a dependency, and showing existing dependencies.
- Voting dots and a timer for workshops; presentation mode through frames.
- Board activity history (who changed what), from the ops log.
- Board thumbnails in the sidebar and on pages (rendered locally, not synced).
- iPad layout with Apple Pencil (the engine already takes touch and pen).
- Op-log compaction (ADR 015), more urgent once boards are in use.
