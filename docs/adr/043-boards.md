# ADR 043: Boards (whiteboard) and a live layer for team boards

Date: 2026-11-27 · Status: **accepted** 2026-11-27 (plan: docs/whiteboard-plan.md; W1 built)

## Context

The user wants a whiteboard in the app, close to Miro's core: drawing, shapes and arrows,
stickies and text, frames and images, with tasks and notes on it, and live collaboration for
the team. The app must stay fast and lean. ADR 015 and ADR 033 rejected "live presence,
two-way websockets, per-keystroke sync, CRDT text merge". This ADR keeps the last of those
rejected and **amends the first** for boards only.

Agreed with the user (2026-11-27): ops plus an ephemeral live layer; team members only for
now, with a browser render and per-board share links for outsiders planned for later (from a
future operator console); all V1 tools (ink, shapes and connectors, stickies and text, frames
and images); live task cards, sticky → task, boards owned by a project/epic/task, note
cards; export, comments, MCP tools and templates in the first release; an in-house Canvas 2D
engine; mouse, trackpad and pen; a Boards sidebar section like Notes.

## Decisions

**Boards are ordinary entities.** `board_folders`, `boards`, `board_elements` and
`board_comments` (migration 25, one schema bump for the whole plan) go through
`core::execute` with ops and inverses, sync, undo and soft delete. One element per row,
with separate columns for independently edited properties (position, size, colours, text),
so latest-edit-wins per field (ADR 015) keeps concurrent edits of different properties.

**One op per gesture.** A drag, resize, stroke or eraser pass writes one batch on release;
text is saved on blur or after a pause. Pointer moves never become ops. Stroke points are
stored normalized to the element's box, so moving, resizing or rotating a stroke writes
only its geometry, never its points.

**Elements stay out of the snapshot.** New reads `board_elements(board_id)` and
`board_changes(board_id, after_seq)` load one board and catch it up after a pull, so start
time does not grow with boards.

**Spaces.** A board lives in one space (ADR 033); a team board references team rows only, a
personal board may reference team rows. Repairs for board rows are listed in the plan
(section 3) and follow ADR 015's table; in the team space the server repairs.

**Images are attachments** (`attachments.board_id`, owner CHECK rebuilt as in 0019).

**In-house Canvas 2D engine** in `features/boards/engine/`, free of React, Tauri and store
imports, behind a `BoardSource` interface, so a browser build can reuse it later. Three
canvas layers, culling with a spatial index, cached paths, level of detail; a DOM overlay
only for the element being edited. No CSS repeating gradients (docs/rendering-performance.md).

**Live layer for team boards (amends ADR 015/033).** Presence, cursors, selections,
in-progress drags and strokes, editing markers, laser and follow mode travel through an
**ephemeral relay** on the server: `POST /team/live/{board_id}` up (rate-limited, ≤ 15 Hz
per device) and `GET /team/live/{board_id}/events` (SSE) down, members only, held in memory,
never stored. The shell owns the connection (`live_join`, `live_send`, `live_leave`, event
`live://frame`). It reuses axum, SSE and ureq: **no new dependency**. Without it, boards
still work through ops. While a team board is open its edits push after 300 ms instead of 2 s.

**Still rejected**: CRDT text merge (two people typing in one sticky: latest edit wins, with
a live "editing" marker); per-row permissions in the replicated team log; storing live
frames.

**IPC surface** (CLAUDE.md's list gains each one in the milestone that builds it): reads
`board_elements`, `board_changes` (W1); the live relay `live_join/send/leave` (W6);
`save_image` gains `.pdf` (W8).

**Proposed dependency, decided separately with W8**: `svg2pdf` (+ `usvg`) in the desktop
shell for PDF export. PNG and SVG export need nothing new (one `Painter` with Canvas and SVG
backends in the engine).

## As built, W1

The core, migration 25 and the reads follow the plan. Where they differ or settle a detail:

- **Board folders nest** like note folders (ADR 042), decided by the user 2026-11-29 in place
  of one level: at most 8 deep, a deleted folder's content moves up one level, a loop made by a
  merge is untied (the latest move wins).
- **Search is two FTS tables** (`boards_fts`, `board_elements_fts`), external content like
  `notes_fts`, not one `board_fts` keyed by unindexed ids: that one would be scanned whole on
  every text edit. The read is its own command, `search_boards`, as for notes.
- **A new element's op holds only the fields it has.** Each written field is also a row of
  `field_clocks`; leaving the absent ones out halves them (a stroke writes 12 of 28) and
  merges the same, since a field never written loses to any write.
- **An update writes only fields that change**, so a gesture that repeats a value does not win
  over a teammate's concurrent edit of it.
- **Elements deleted meanwhile are skipped** by `UpdateBoardElements` and
  `DeleteBoardElements`: one deleted sticky must not fail a drag of forty.
- **Deleting does in one batch what a merge repairs**: what sat in a deleted frame leaves it,
  connectors on a deleted element get a free end. What points is deleted before what it
  points at, so a sync page that ends inside the batch needs no repair. Deleting a project,
  epic or task releases its boards.
- **Element repairs only read the boards an incoming op touched**; a pull that changes no
  board reads no element.
- **Owner repair**: in a personal space, an owner chosen after its row was deleted here is
  left alone (it is the team's row, shared under the same id, ADR 033). A team space always
  clears it. Also repaired: a board or folder in a deleted folder goes to the top level.
- **Points are specified now** (`boards/points.rs`, shared vectors in
  `test-vectors/board-points.json`), because freeing a connector's end writes them.
- **Coordinates are rounded** to 1/1000 of a world unit (angles to 1e-6), so they survive
  JSON unchanged on every replica.
- **All four entities are known to sync from schema 25**, comments included though their
  commands come with W7: a replica that did not know them would refuse the ops later.
- Board elements and comments are not listed in `Changes.team_ids`: they live where their
  board does.

Measured (release build, Linux desktop): `board_elements` on 5,000 elements 7.5 ms (budget
50 ms), `board_changes` 0.6 ms, snapshot with 100,000 board elements unchanged. A board of
5,000 elements takes about 13 MB of database (rows, ops and field clocks), more than the plan's
estimate of 3 MB for 5,000 ops, which left out the clocks and indexes.

## As built, W2

- Panning moves the drawn pixels by whole device pixels and draws the new edge; no larger
  bitmap. A gesture is previewed on the interaction layer and written once, on release.
- Text under 5 screen px is drawn as bars made from its length, without measuring it.
- A text box is as high as its lines: its width is dragged, its height follows. A line is
  edited by its two ends. Frames stay upright when turned with what they hold.
- The order of frames (list, ←/→) is their reading order on the board; it is not stored.
- Guides and the grid snap together: a guide wins, Ctrl turns both off. "Snap to grid" and
  the camera are kept per machine.
- Copies of elements go above everything, copied frames below; a duplicated board keeps its
  own z-order. The clipboard holds elements within the app only, with their text as fallback.
- "Save as template" waits for the templates (W9).

## As built, W3

- **Strokes**: smoothed while drawn, simplified within half a screen pixel (and never more than
  0.5 world units), split past 4,000 points. A pen whose pressure does not vary is stored
  without it. Even strokes are drawn as a line, the others as a filled outline; what is
  computed is cached by the points, so moving a stroke computes nothing.
- A highlighter's stroke is a stroke whose `style` says `highlight`: drawn at 40 %, in colours
  of its own that are bright in every theme.
- **Connectors**: an end on an element's `center` goes to the nearest edge of its outline
  (straight) or to the side that faces the other end (elbow, curve); the other anchors are
  fixed. The scene indexes a connector by its route and reroutes it when what it is attached
  to changes; nothing is written for that. Only a free end is moved by dragging a connector.
  `path`, `start` and `end` are kept in `style`.
- Deleting an element leaves its connectors where they were on the screen until the core's
  answer frees their ends; the store does not compute that itself.
- **Images** are attachments of the board, created in the same batch as their element. Copied
  to another board, or with their board, they get an attachment of their own with the same
  content. Deleting an image element keeps its attachment (undo, a teammate's copy): its file
  is freed with the board, or from Settings → Files.
- The shell reads an image's size from its header (`image_size.rs`, PNG, JPEG with its
  orientation, GIF, WebP) and returns it with the stored file. A picture is drawn whole in the
  middle of its box, so an unknown size never distorts it.
- Decoded images are kept at halved sizes, at most 2,048 px, 256 MB in all.

## As built, W4

- **Cards are drawn from the store**: the page makes a `Card` of the task or note, kept while
  its rows are the same objects, and draws again only when a card of the board changes. The
  engine knows nothing of tasks.
- **A missing row** reads "Deleted task" or "Deleted note": the store cannot tell a deleted row
  from one that is not on this device. Such a card is left out of copies, which the core would
  refuse whole.
- **Sticky to task** also takes texts and shapes with something written on them. The tasks are
  ranked in the board's reading order. A team task made from a personal board works in one
  batch: the team part runs first.
- **A task dragged from a list or the board view is dropped on a board in the sidebar** (the
  canvas and those views are never on screen together); its card goes to the right of what is
  there. On the canvas, cards come from the search panel, by a click or a drag. Lineage has no
  task drag, so it has none here either.
- **`boards_showing(ref_id)`** is a new read, over the `ref_id` index of migration 25: the task
  and note pages list the boards that show them. Elements are not in the snapshot.
- A board made from a page goes to its owner's space. A project's boards include its epics' and
  tasks', an epic's its tasks'.
- `board:<id>` links may name an element (`board:<id>#<element id>`); "Copy link" is in the
  board's menu and in the selection's Arrange menu.
- Board keys work only on the board itself, so a task opened beside it keeps its own.
- **The startup budget is 10 KB gzipped for all of W1 to W9**, up from 5 (2026-11-29). W4 is at
  +7.2 KB (590.8 to 598.0 KB; 28.6 KB raw, about 0.4 ms of compiling in Node on one machine).
  The files are in the app, so nothing is downloaded at launch. Loading `BoardsTree` on demand
  makes startup larger (a shared chunk is split, +2 KB); moving the board-only writes out of
  `store/actions.ts` saves 0.65 KB. The board page still loads on demand. Checked by hand.

## As built, W5

- **`share_board(board_id, project_ids)`** is a new write beside `share_project`, as one undo
  step across both spaces. The board keeps its ids, frames, connectors and z-order; it goes to
  the top level of the team's boards. Its images' content is copied. The projects whose tasks it
  shows may go along; a card of a task or note that stays personal becomes a sticky with its
  title. An owner that stays personal is left.
- **A shared project takes the boards** it, its epics and its tasks own. The dialog lists them and
  the titles the team will read; a project without boards is still shared at once.
- **Sharing again after an undo**: the team still has the rows, deleted, under the same ids, so a
  create of one brings it back whole (`Batch::revive`, only while sharing, an ordinary `restore`
  op). This also fixes `share_project`, which failed the second time.
- **Undo in a team space** did nothing for an added element: a create leaves `deleted_at` out, so
  the field had no clock. A field nobody wrote since the create now counts as the create's.
- **Sync rounds.** An edit of a team board starts a round 300 ms after the first one (not the
  last, so someone who keeps drawing is followed), and the team's announced head one at once.
  These rounds are of the team space only. No IPC says which board is open: an edit of a board's
  element is the sign. An announcement during a round is looked at when it ends (it was lost
  until the next one), a round whose team part failed is not repeated at once (it was, without a
  pause, while team edits were waiting), and a stream that reconnects starts a round, so offline
  edits do not wait for the cycle.
- **A batch with only board elements and comments** makes the open board catch up and reads no
  snapshot. A board that changed space is read whole, as each space's log counts apart.
- **`unknown_refs`** in what a board's reads return: cards whose row no space here has read
  "Private task" or "Private note", other missing ones "Deleted". Remove is Delete; **Restore is
  not built** (no command restores a task; undo does).
- A picture whose file has not arrived is tried again after 0.5 to 8 s, then when drawn.
- **Measured** (debug build, two desktops and the server on one machine): a finished edit is in
  the other's database after 0.36 s (median of 12, 0.37 s at most; the same while one edits
  without pause). A network adds its round trips: about five per round, on each side.

## As built, W6

- **The relay** (`crates/server/src/live.rs`) does not read frames: it checks who sends them, how
  many (15 batches a second, 8 KB each) and passes them on, stamped with the sender's device and
  member. A device is on a board while its stream is open and it says something every 20 s; the
  desktop's shell pings every 6 s, as a hidden window's timers sleep. A room goes with its last
  device (nothing is kept 60 s). Membership is checked again every 5 s.
- Every frame says how something is now (but ink and laser points and `settle`), each side sends
  only what changed, and everything again every 5 s, after a failure and when someone comes. So
  there is no `hello` or `bye`: the server's roster says who is there, and a lost frame heals.
  Nothing is sent to an empty board.
- The page sends the next batch when the last one got through, so a slow network makes fewer
  frames, not a queue. The shell holds none.
- **Not told**: what is being created (a shape, a connector, a copy) and a connector's ends while
  dragged; they appear when written. More than 40 elements are one box.
- **Views** are told five times a second; there is no "follow me" frame. An avatar's menu has
  "Show their view" and "Follow", which ends with a move of one's own.
- A member's colour is their own, else by the order of joining, so it is the same everywhere.
- The laser (X) is on team boards only.
- The server sends small events at once (`TCP_NODELAY`), and a token's last use is written once a
  minute (it was a commit for every request).
- **Measured**: the relay with five members at 14 batches a second each, debug build: median
  1.8 ms, p95 2.6 ms, none lost. Between two debug desktops on one machine, from a pointer event
  to the other page: median 12 ms, p95 26 to 33 ms (60 moves; the pause between batches adds up to
  72 ms while the pointer keeps moving). A network adds its own delay. No WebSocket is needed here;
  a real network is still to be measured.
- **Startup**: +0.15 KB gzipped (+7.7 of 10). The live code is a chunk of 5.2 KB, loaded by a
  team board. `components/ui` imported by a chunk that a lazy page loads splits the startup chunk
  (+2 KB), so the avatar list is in the board's chunk.

## As built, W7

- **A thread** is a root and its replies (one level). Its place is a point of the board, or a place
  on an element as parts of its box (0 to 1, turned with it), so it follows moves, resizes and
  rotations without being written; on a connector it is half way between the ends.
- **An element that goes** leaves its threads where they were, at a point of the board, in the same
  batch; a merge that leaves one on a deleted element is repaired the same way.
- **Deleting the first comment** deletes the thread in one op: its replies stay live rows, which
  whoever shows threads leaves out (`threadsOf`; W9's tools must too). The reads keep them, as undo
  tells only of the first comment: a board opened in between would lose the replies.
- In a team space only the author edits or deletes a comment; anyone resolves or reopens a thread.
- **Notices**: `Notice.board_id` and `thread_id` (not `element_id`, as planned: a thread need not be
  on an element), and the kind `reply` for answers in a thread one started; a reply that also
  mentions its reader is one `mention`. A batch of comments reads the notices again without the
  snapshot. `?thread=` opens a board on a thread.
- **Sharing a board** takes its threads along, written as the one who shares it, so a teammate
  mentioned in them is told then. A thread on an element that is left out is left out.
- Comments on a personal board are by "You"; a mention there is only highlighted.
- Pins are drawn above everything, in their author's colour (`shades.ts`, as the live layer), and
  follow a drag, one's own or a teammate's. Only Select and Comment (K) pick them.
- A reply that was not sent is kept while the board is open; one that was refused comes back.
- **Measured** (debug build, two desktops and the server on one machine): a mention is among the
  other's notices after 0.35 s, a reply in their open thread after 0.43 s. Notices among 100,000
  board ops: 0.13 ms (release).
- **Startup**: +0.4 KB gzipped (+8.1 of 10), so W8 and W9 have under 2 KB.

## As built, W8

- **Export as an image…** (a board's ⋯ menu; a dialog of its own chunk): the whole board, a frame or
  the selection (with what sits in a selected frame), as PNG (1, 2 or 4 times, saved or copied) or
  SVG (saved), in the light colours, with the page's colour behind or nothing. No grid, pins or cursors.
- A frame is the image's edge, with all that reaches into it; the rest has 24 px around it.
- `engine/svg.ts` is the second `Painter`; `engine/export.ts` says what is shown and calls
  `drawElement` at a zoom without level of detail. Opacity is set on each thing drawn, as on the
  canvas: a group's would blend a fill with its border.
- A PNG is scaled down where a canvas would be too large (16,384 px a side, 64 million px in all);
  the dialog says so.
- **Pictures are read back from a canvas**, which the `tm:` protocol allows the app's own page since
  W8: image responses carry `Access-Control-Allow-Origin` for the app's origins (and the dev server's
  in debug builds). Without it any board with a picture fails to export. The CSP is unchanged
  (`fetch` of `tm:` and of the app's own files stays blocked). Only an export asks for them this way,
  so drawing a board does not depend on it. At most 4096 px a side; a JPEG stays one, all else is PNG.
  The dialog says how many could not be read.
- **Embed fonts** puts the parts of the bundled Inter with the text's letters in the SVG, each a
  chunk loaded then (97 KB of base64 for Latin). Without it the reader's Inter, or its sans-serif.
- `lib/imageFile.ts` (file names, the save dialog, the clipboard) is shared with the Roadmap.
- **Checked**: a board of ten elements (three kinds of pictures, no ink), exported both ways in the
  debug app; its SVG drawn by WebKitGTK and the PNG differ in no pixel by more than 39 of 255.
- **Startup**: +0.1 KB gzipped (+8.3 of 10).

**PDF is not built: a proposal.** `svg2pdf` 0.13 (MIT OR Apache-2.0) with `image` and `text` adds 42
crates to our lock, and uses `usvg` 0.45 beside the server's 0.50. It does not read the WOFF2 fonts
the app bundles, so it needs TTF files in the binary (the server's are 1.25 MB) or the text as
outlines. The alternatives are none (an SVG prints to PDF from a browser) or a page that holds the
PNG, which needs no crate but has no text.

## As built, W9

- **`CreateBoardFromTemplate { template, board }`**, where `template` is `built_in` (a key) or `board`
  (an id): one batch, ids of its own, the title and background of the template unless given. "Save as
  template" is the same command with `is_template`. Comments, the owner and the folder are not copied.
- **A copy** gets images as attachments of its own (one per file), keeps cards of live tasks and notes,
  and has an empty sticky in place of a card or image whose row is gone, so connectors keep their ends.
  It is made in the space of the board it copies; the picker offers no other.
- **Built-in templates** are `crates/core/src/boards/templates/*.json` (brainstorm, retrospective,
  kanban, mind_map, story_map, week); the picker imports the same files for its thumbnails, drawn by
  the engine. A snapshot test holds what each makes; a test holds that the two lists agree.
- **New board** opens the picker wherever it was asked for (`NewBoardHost`, as `ShareHost`; Enter takes
  Blank). Templates are in it, with Edit and Delete, and not in the sidebar, the palette's list, the
  `[[` search or a project's boards; the search of what is on boards still finds them. Their page has
  a badge, "New board from it" and "Make it a board".
- **MCP** (`crates/mcp/src/boards.rs`, `board_layout.rs`): `list_boards`, `get_board`, `create_board`,
  `add_board_elements`, `update_board_elements`, `delete_board_elements`,
  `make_tasks_from_stickies`. Permissions as for notes. Elements without coordinates go in rows in
  their frame, over nothing, and the frame grows; a new frame fits what goes in it; the rest goes
  beside the board's content. What is put inside a frame is part of it, and a moved frame takes it
  along, as in the app. A connector's ends are at the middle of what it joins. Strokes and images can
  be read of, not added.
- The tools are for personal boards, as all the others are (ADR 033, T5).
- Tasks made of stickies are the user's own unless `owner` is agent (`create_task` is the other way
  round: there the agent writes down its own work, here it takes what the user wrote).
- **Startup**: +0.4 KB gzipped (+8.7 of 10 for all of W1 to W9).

## As built, writes told live (2026-12-04)

W6 told the others only what a gesture is doing; what it **wrote** reached them with the sync
round (300 ms, then about five round trips on each side): a new sticky, a colour, a deletion
or typed text appeared a second or more later over a network. Now every write is also told
on the live layer, the moment it is made, and shown until its change arrives, as a released
drag already was. This reverses W6's "Not told: what is being created": what is created is
told once it is written (still not while it is being drawn out).

- **Frames** `put` (elements added, whole), `patch` (fields written, by element) and `drop`
  (ids deleted); `editing` carries the text typed so far (`text`, at most 4,000 bytes), so a
  sticky fills in as it is typed. Older desktops drop the new kinds and ignore `text`: mixed
  versions only see less. The server and the core are unchanged: the relay does not read
  frames.
- **Held until the scene's element changes**: the element as it was when the news came is
  kept beside it; any change of it (the write itself, or someone else's, which is newer news)
  lets go, as does `SETTLE_MS` (8 s) without one. A patch the scene already has, or a put of
  an element already here, is dropped. A released drag keeps its ghost too; both hold the same
  values and let go together, so one added and moved before it arrives is shown where it went.
- **Not told when added**: task and note cards and pictures (their row or file comes with the
  change, so they would read "Private task" or show nothing), and frames (they would be drawn
  over what they are drawn around). A stroke drawn live is settled as before, not put. Undo
  and redo go through the store, not the board's writer: they arrive with the change.
- **More than 100 elements in one write**, or one element over 3 KB, are left to the change;
  the rest go in frames of at most 3 KB, so a batch keeps room for cursors.
- **Batches are counted in UTF-8 bytes** (the server's limit), not UTF-16 units, and a frame
  that could never fit is left out instead of sent alone (it was refused, and the retry told
  everything again, so one long text could stop the cursors).
- **Elements from others are drawn**, so they are read field by field: kinds, shapes, anchors
  and alignments from the bindings' lists, colours as palette keys or `#rrggbb`, numbers
  bounded, `points` decoded, `style` parsed and kept to the extras the canvas knows; the board
  is the open one, `deleted_at` none. A patch is checked on its element. Drawing the overlay
  is guarded, so a frame that still fails costs that frame of the overlay, not the board.
- Held elements are drawn over the scene, in z-order among themselves, until they arrive; they
  cannot be picked meanwhile.
- **Not measured** between two desktops: the unit tests pass each write from one side's
  `Outbox` to the other's `Others`. A write should now show after one relay hop (W6 measured
  12 ms median from pointer to the other page on one machine) instead of a sync round.

## Designed for, not built

Browser render (`/b/{board_id}` served by the server, the same engine over an HTTP
`BoardSource`), guests as thin clients whose commands the server runs through
`core::execute`, and share links as board-scoped tokens (`board:<id>:view|edit`) managed
from an operator console. Private boards for some members would be a board in its own space.
(Share links and the browser page are built since: ADR 046.)

## Consequences

- Schema 25: the server and every team desktop update together.
- The op log grows faster with boards; op compaction (deferred since ADR 015) becomes more
  pressing.
- A personal instance loads none of the board code until a board is opened and none of the
  live code ever.
- The server gains its first state that is not replicated (the relay), kept in memory only.
- Board images are drawn only by the TypeScript engine (Canvas for the screen and PNG, SVG
  for export), so the server cannot render board images (previews, agents) without running
  the engine. Accepted: the browser render needs that engine anyway.
- Schema 25 stays off `main` until a usable board ships (W1–W3 on stacked branches), so no
  hotfix tag forces a server update for tables nothing uses.

## Rejected

- A third-party whiteboard library: large bundle, a second state model beside the store,
  licence to check against AGPL, and it would not run on the CPU-painted AppImage as tuned.
- SVG/DOM rendering (as Lineage): slows down past a few thousand elements and strokes.
- A Rust SVG renderer in the core, as for roadmaps (ADR 034): a second renderer that would
  have to keep matching the canvas, and no use to a browser build.
- WebSockets now: a new dependency on both ends; kept as the fallback if POST + SSE latency
  misses the 150 ms target.
- One JSON blob per element: a move and a recolour by two people would overwrite each other.
- Elements in the global snapshot: start time would grow with every board.
- A pixel eraser: splits strokes into many rows and ops.
