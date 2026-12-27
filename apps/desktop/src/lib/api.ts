import { convertFileSrc } from "@tauri-apps/api/core";
import { open, save } from "@tauri-apps/plugin-dialog";
import {
  commands,
  events,
  type IssuedShareLink_Serialize as IssuedShareLink,
  type NewShareLink_Deserialize as NewShareLink,
} from "../bindings";
import type {
  Activity,
  AgentActivity,
  AgentNote,
  AgentSession,
  AgentSettings,
  AgentStart,
  BoardCard,
  BoardContent,
  BoardHit,
  CalendarEvent,
  CalendarFeedLink,
  CalendarStatus,
  Capture,
  Changed,
  Changes,
  ClaudeCheck,
  Command,
  CommandError,
  EventRange,
  GitInfo,
  IcsFeedInput,
  IcsFeedUpdate,
  InviteOffer,
  IssuedCalendarFeedLink,
  IssuedTeamInvite,
  JiraIssueType,
  JiraProjectChoice,
  JiraStatus,
  JoinMode,
  LiveUpdate,
  McpSetup,
  Member,
  NewTeamInvite,
  NoteHit,
  Notice,
  PlanUsage,
  ProjectFolder,
  ShareLinks,
  Snapshot,
  Space,
  StoredUpload,
  SyncStatus,
  TeamInvite,
  TeamPerson,
  TeamPersonChange,
  TerminalScan,
  TranscriptHit,
  TranscriptSegment,
} from "./types";

/** A failure reported by the core (`invalid`, `not_found`, `internal`) or by Tauri itself. */
export class ApiError extends Error {
  constructor(
    readonly kind: string,
    message: string,
  ) {
    super(message);
    this.name = "ApiError";
  }
}

type Result<T> = { status: "ok"; data: T } | { status: "error"; error: CommandError | string };

async function unwrap<T>(call: Promise<Result<T>>): Promise<T> {
  const result = await call;
  if (result.status === "ok") return result.data;
  const { error } = result;
  // Framework failures (unknown command, bad argument) arrive as plain strings.
  if (typeof error === "string") throw new ApiError("internal", error);
  throw new ApiError(error.kind, error.message);
}

/** Everything the UI may ask of the core. Injected into the store so tests can fake it. */
export interface Api {
  snapshot(): Promise<Snapshot>;
  /** `space` names where rows without a container go (ADR 033); the personal space by default. */
  execute(commands: Command[], space?: Space): Promise<Changes>;
  /** The team space's live entities; `null` without a team (ADR 033). Absent in some tests. */
  teamSnapshot?(): Promise<Snapshot | null>;
  /** Moves a personal project to the team space (ADR 033). */
  shareProject?(projectId: string): Promise<Changes>;
  /** Moves a personal board there, with the projects of its cards that go along (ADR 043). */
  shareBoard?(boardId: string, projectIds: string[]): Promise<Changes>;
  /** Mentions and assignments by teammates after op `after`, newest first (ADR 033). */
  teamNotices?(after: number, limit: number): Promise<Notice[]>;
  undo(): Promise<Changes | null>;
  redo(): Promise<Changes | null>;
  search(text: string, limit: number): Promise<string[]>;
  taskActivity(taskId: string, limit: number): Promise<Activity[]>;
  /** Reads a quick-capture line (read-only). `today` is the local date. */
  parseCapture(text: string, today: string): Promise<Capture>;
  /** A meeting's transcript (Scribe); absent in tests that do not need it. */
  transcript?(meetingId: string): Promise<TranscriptSegment[]>;
  /** Transcript lines matching every word, best first. */
  searchTranscripts?(text: string, limit: number): Promise<TranscriptHit[]>;
  /** Notes matching every word of their title or body, best first (ADR 032). */
  searchNotes?(text: string, limit: number): Promise<NoteHit[]>;
  /** Boards matching every word, by title, then by an element's text (ADR 043). */
  searchBoards?(text: string, limit: number): Promise<BoardHit[]>;
  /** Everything on a board; absent in tests that do not need it. */
  boardElements?(boardId: string): Promise<BoardContent>;
  /** The boards with a card of a task or note. */
  boardsShowing?(refId: string): Promise<BoardCard[]>;
  /** What changed on a board since an earlier read's `head`. */
  boardChanges?(boardId: string, afterSeq: number): Promise<BoardContent>;
  onChanged(handler: (event: Changed) => void): Promise<() => void>;
  /** Attachments and links; absent where there is no file system (some tests). */
  files?: FilesApi;
  /** The calendar connection (ADR 014); absent in tests that do not need it. */
  calendar?: CalendarApi;
  /** Jira Cloud (ADR 049); absent in tests that do not need it. */
  jira?: JiraApi;
  /** The sync server (ADR 015); absent in tests that do not need it. */
  sync?: SyncApi;
  /** Claude Code sessions (ADR 017); absent in tests that do not need it. */
  agents?: AgentsApi;
  /** The live layer of team boards (ADR 043); absent in tests that do not need it. */
  live?: LiveApi;
}

/** What the others on a team board are doing right now; nothing of it is stored. */
export interface LiveApi {
  /** Joins a board's live layer, leaving the one joined before. Goes on trying. */
  join(boardId: string): Promise<void>;
  /** Sends frames (a JSON array); done when the server has them. */
  send(boardId: string, frames: string): Promise<void>;
  leave(boardId: string): Promise<void>;
  onUpdate(handler: (update: LiveUpdate) => void): Promise<() => void>;
}

export const tauriLive: LiveApi = {
  join: async (boardId) => {
    await unwrap(commands.liveJoin(boardId));
  },
  send: async (boardId, frames) => {
    await unwrap(commands.liveSend(boardId, frames));
  },
  leave: async (boardId) => {
    await commands.liveLeave(boardId);
  },
  onUpdate: (handler) => events.liveUpdate.listen((event) => handler(event.payload)),
};

/** Claude Code sessions started from tasks, their settings and project folders. */
export interface AgentsApi {
  /** Starts a session; it is recorded (as failed) even when Claude Code cannot start. */
  start(input: AgentStart): Promise<AgentSession>;
  /** A follow-up message to an ended session. */
  send(sessionId: string, message: string): Promise<void>;
  cancel(sessionId: string): Promise<void>;
  openTerminal(sessionId: string): Promise<void>;
  /** Brings up a session's conversation in the Claude desktop app (ADR 029). */
  openDesktop(sessionId: string): Promise<void>;
  /** What running sessions are doing now. */
  live(): Promise<AgentActivity[]>;
  /** The opening context a session on this task would get. */
  brief(taskId: string): Promise<string>;
  notes(taskId: string, sessionId: string | null, limit: number): Promise<AgentNote[]>;
  settings(): Promise<AgentSettings>;
  saveSettings(settings: AgentSettings): Promise<AgentSettings>;
  /** Checks Claude Code runs with these settings (not saved). */
  detect(settings: AgentSettings): Promise<ClaudeCheck>;
  /** The Claude plan's 5-hour and weekly usage, read with Claude Code's sign-in. */
  planUsage(): Promise<PlanUsage>;
  /** Reads the Claude Code sessions run in a terminal now (their new transcripts). */
  scanTerminal(): Promise<TerminalScan>;
  /** Installed WSL distributions (empty outside Windows). */
  distros(): Promise<string[]>;
  /** This computer's MCP server, for adding it to the user's own Claude (Settings → MCP). */
  mcpSetup(): Promise<McpSetup>;
  /** This device's id: sessions with it ran here, so their folders exist here. */
  device(): Promise<string>;
  folders(): Promise<ProjectFolder[]>;
  setFolder(projectId: string, path: string | null): Promise<ProjectFolder[]>;
  /** Where the project folder's git repository stands; null when it is not one. */
  projectGit(projectId: string): Promise<GitInfo | null>;
  /** Asks for a folder; null when cancelled. */
  pickFolder(): Promise<string | null>;
  /** Called with each activity update (`activity: null` when a run stopped). */
  onActivity(handler: (event: AgentActivity) => void): Promise<() => void>;
}

export const tauriAgents: AgentsApi = {
  start: (input) => unwrap(commands.agentStart(input)),
  send: async (sessionId, message) => {
    await unwrap(commands.agentSend(sessionId, message));
  },
  cancel: async (sessionId) => {
    await unwrap(commands.agentCancel(sessionId));
  },
  openTerminal: async (sessionId) => {
    await unwrap(commands.agentOpenTerminal(sessionId));
  },
  openDesktop: async (sessionId) => {
    await unwrap(commands.agentOpenDesktop(sessionId));
  },
  live: () => unwrap(commands.agentLive()),
  brief: (taskId) => unwrap(commands.agentBrief(taskId)),
  notes: (taskId, sessionId, limit) => unwrap(commands.agentNotes(taskId, sessionId, limit)),
  settings: () => unwrap(commands.agentSettings()),
  saveSettings: (settings) => unwrap(commands.setAgentSettings(settings)),
  detect: (settings) => unwrap(commands.detectClaude(settings)),
  planUsage: () => unwrap(commands.claudePlanUsage()),
  scanTerminal: () => unwrap(commands.scanTerminalSessions()),
  distros: () => commands.listWslDistros(),
  mcpSetup: () => commands.mcpSetup(),
  device: () => unwrap(commands.agentDevice()),
  folders: () => unwrap(commands.projectFolders()),
  setFolder: (projectId, path) => unwrap(commands.setProjectFolder(projectId, path)),
  projectGit: (projectId) => unwrap(commands.projectGit(projectId)),
  pickFolder: async () => {
    const picked = await open({ directory: true, multiple: false });
    return typeof picked === "string" ? picked : null;
  },
  onActivity: (handler) => events.agentActivity.listen((event) => handler(event.payload)),
};

/**
 * Sync with task-master servers: connect, sign in, join, status. There are two connections
 * (ADR 055), told apart by the space they sync: one's own tasks, and the team's.
 */
export interface SyncApi {
  /** As this device knows it, without waiting for the server: `onChanged` tells more. */
  status(space: Space): Promise<SyncStatus>;
  /**
   * Reads the server's `/info` and saves its address. Signed in at once where the other
   * connection already is.
   */
  connect(space: Space, url: string): Promise<SyncStatus>;
  /** Saves (after checking) a token made on the server. */
  setToken(space: Space, token: string): Promise<SyncStatus>;
  /** Signs in with the server's OpenID provider in the browser (up to 5 minutes). */
  signIn(space: Space): Promise<SyncStatus>;
  /**
   * Starts syncing one's own tasks: merge this device's data with the server's, or replace
   * it. A team has nothing to choose: it syncs once signed in.
   */
  join(mode: JoinMode): Promise<SyncStatus>;
  syncNow(space: Space): Promise<SyncStatus>;
  disconnect(space: Space): Promise<SyncStatus>;
  /** Called when a round starts and ends, and when an account changes. */
  onChanged(handler: (space: Space, status: SyncStatus) => void): Promise<() => void>;
  /** Board share links (ADR 046): of one board, or of every board on both servers. */
  shareLinks(boardId: string | null): Promise<ShareLinks>;
  /** Makes a link; its token and URL come back this once. */
  createShareLink(link: NewShareLink): Promise<IssuedShareLink>;
  revokeShareLink(space: Space, id: string): Promise<null>;
  /**
   * Sets the signed-in member's picture (ADR 047): the image's bytes, or `null` to remove
   * it. The server writes the member; the team round that follows brings it here.
   */
  setMemberPicture?(bytes: Uint8Array | null): Promise<Member>;
  /** The team's people, invites and devices (ADR 048); absent in tests that do not need it. */
  team?: TeamAdminApi;
}

/** Joining a team with an invite link and, for its admins, running it (ADR 048). */
export interface TeamAdminApi {
  /** What an invite link offers; uses nothing up. */
  previewInvite(link: string): Promise<InviteOffer>;
  /** Joins with it: this device is signed in and the team's space syncs. */
  joinTeam(link: string, deviceName: string): Promise<SyncStatus>;
  /**
   * Leaves the team on every device of this person. One's own tasks stop syncing too when
   * they used the same server.
   */
  leaveTeam(): Promise<SyncStatus>;
  /** A link that signs in another device of this person, once, within the hour. */
  inviteOwnDevice(): Promise<IssuedTeamInvite>;
  // The rest is for admins: the server refuses others.
  people(): Promise<TeamPerson[]>;
  changePerson(id: string, change: TeamPersonChange): Promise<TeamPerson>;
  removePerson(id: string): Promise<null>;
  revokeDevice(id: string, name: string): Promise<null>;
  /** Invites nobody used yet. */
  invites(): Promise<TeamInvite[]>;
  /** Makes an invite; its link comes back this once. */
  createInvite(invite: NewTeamInvite): Promise<IssuedTeamInvite>;
  revokeInvite(id: string): Promise<null>;
}

export const tauriSync: SyncApi = {
  status: (space) => commands.syncStatus(space),
  connect: (space, url) => unwrap(commands.syncConnect(space, url)),
  setToken: (space, token) => unwrap(commands.syncSetToken(space, token)),
  signIn: (space) => unwrap(commands.syncSignIn(space)),
  join: (mode) => unwrap(commands.syncJoin(mode)),
  syncNow: (space) => commands.syncNow(space),
  disconnect: (space) => unwrap(commands.syncDisconnect(space)),
  onChanged: (handler) =>
    events.syncChanged.listen(({ payload }) => handler(payload.space, payload.status)),
  shareLinks: (boardId) => unwrap(commands.shareLinks(boardId)),
  createShareLink: (link) => unwrap(commands.createShareLink(link)),
  revokeShareLink: (space, id) => unwrap(commands.revokeShareLink(space, id)),
  setMemberPicture: (bytes) => unwrap(commands.setMemberPicture(bytes ? Array.from(bytes) : null)),
  team: {
    previewInvite: (link) => unwrap(commands.previewInvite(link)),
    joinTeam: (link, deviceName) => unwrap(commands.joinTeam(link, deviceName)),
    leaveTeam: () => unwrap(commands.leaveTeam()),
    inviteOwnDevice: () => unwrap(commands.inviteOwnDevice()),
    people: () => unwrap(commands.teamPeople()),
    changePerson: (id, change) => unwrap(commands.changeTeamPerson(id, change)),
    removePerson: (id) => unwrap(commands.removeTeamPerson(id)),
    revokeDevice: (id, name) => unwrap(commands.revokeTeamDevice(id, name)),
    invites: () => unwrap(commands.teamInvites()),
    createInvite: (invite) => unwrap(commands.createTeamInvite(invite)),
    revokeInvite: (id) => unwrap(commands.revokeTeamInvite(id)),
  },
};

/**
 * Calendar sync with Google, a CalDAV account (ADR 037) or, on Windows, classic Outlook
 * (ADR 030): settings, status and
 * the read-only events of shown calendars.
 */
export interface CalendarApi {
  status(): Promise<CalendarStatus>;
  /** Opens the Google sign-in in the browser and waits for it (up to 5 minutes). */
  connect(clientId: string, clientSecret: string): Promise<CalendarStatus>;
  disconnect(): Promise<CalendarStatus>;
  setShown(calendarId: string, shown: boolean): Promise<CalendarStatus>;
  syncNow(): Promise<CalendarStatus>;
  setRunner?(runner: "this_device" | "server"): Promise<CalendarStatus>;
  /** Classic Outlook on this PC: no sign-in, Outlook's own account is used. */
  connectOutlook?(): Promise<CalendarStatus>;
  disconnectOutlook?(): Promise<CalendarStatus>;
  /** Shows an event of the Outlook calendar in Outlook. */
  openInOutlook?(eventId: string): Promise<void>;
  /**
   * A CalDAV account (iCloud, Fastmail, Nextcloud; ADR 037): checks the sign-in and keeps
   * the password in the OS keychain. An empty password keeps the stored one.
   */
  connectCaldav?(serverUrl: string, username: string, password: string): Promise<CalendarStatus>;
  disconnectCaldav?(): Promise<CalendarStatus>;
  /** Additive read-only iCalendar (.ics / webcal://) feed subscriptions. */
  addIcsFeed?(input: IcsFeedInput): Promise<CalendarStatus>;
  updateIcsFeed?(id: string, update: IcsFeedUpdate): Promise<CalendarStatus>;
  removeIcsFeed?(id: string): Promise<CalendarStatus>;
  /** Outbound private .ics subscription links hosted by the personal sync server. */
  calendarFeeds?(): Promise<CalendarFeedLink[]>;
  createCalendarFeed?(label: string, privateTitles: boolean): Promise<IssuedCalendarFeedLink>;
  revokeCalendarFeed?(id: string): Promise<void>;
  events(range: EventRange): Promise<CalendarEvent[]>;
  /** Called when a sync starts and ends. */
  onSynced(handler: (status: CalendarStatus) => void): Promise<() => void>;
}

export const tauriCalendar: CalendarApi = {
  status: () => unwrap(commands.calendarStatus()),
  setRunner: (runner) => unwrap(commands.setCalendarRunner(runner)),
  connect: (clientId, clientSecret) => unwrap(commands.googleConnect(clientId, clientSecret)),
  disconnect: () => unwrap(commands.googleDisconnect()),
  connectOutlook: () => unwrap(commands.outlookConnect()),
  disconnectOutlook: () => unwrap(commands.outlookDisconnect()),
  openInOutlook: async (eventId) => {
    await unwrap(commands.outlookOpenEvent(eventId));
  },
  connectCaldav: (serverUrl, username, password) =>
    unwrap(commands.caldavConnect(serverUrl, username, password)),
  disconnectCaldav: () => unwrap(commands.caldavDisconnect()),
  addIcsFeed: (input) => unwrap(commands.icsFeedAdd(input)),
  updateIcsFeed: (id, update) => unwrap(commands.icsFeedUpdate(id, update)),
  removeIcsFeed: (id) => unwrap(commands.icsFeedRemove(id)),
  calendarFeeds: () => unwrap(commands.calendarFeeds()),
  createCalendarFeed: (label, privateTitles) =>
    unwrap(commands.createCalendarFeed(label, privateTitles)),
  revokeCalendarFeed: async (id) => {
    await unwrap(commands.revokeCalendarFeed(id));
  },
  setShown: (calendarId, shown) => unwrap(commands.setCalendarShown(calendarId, shown)),
  syncNow: () => unwrap(commands.calendarSyncNow()),
  events: (range) => unwrap(commands.calendarEvents(range)),
  onSynced: (handler) => events.calendarSynced.listen((event) => handler(event.payload)),
};

/**
 * Jira Cloud (ADR 049): the site and its API token, which projects come in and where, how
 * Jira statuses map to ours, the sync interval, and "Send to Jira" on a task.
 */
export interface JiraApi {
  status(): Promise<JiraStatus>;
  /** Checks the token and keeps it in the OS keychain. An empty token keeps the stored one. */
  connect(site: string, email: string, token: string): Promise<JiraStatus>;
  disconnect(): Promise<JiraStatus>;
  refreshProjects(): Promise<JiraStatus>;
  setProject(id: string, choice: JiraProjectChoice): Promise<JiraStatus>;
  /** Maps a Jira status to one of ours; `null` is automatic. */
  setStatus(jiraStatusId: string, statusId: string | null): Promise<JiraStatus>;
  /** Minutes between syncs; 0 syncs only on demand. */
  setInterval(minutes: number): Promise<JiraStatus>;
  syncNow(): Promise<JiraStatus>;
  issueTypes(projectKey: string): Promise<JiraIssueType[]>;
  /** Creates an issue from the task and links them; resolves to the issue's key. */
  sendTask(taskId: string, projectKey: string, issueTypeId: string): Promise<string>;
  /** Called when a sync starts and ends, and after a settings change. */
  onSynced(handler: (status: JiraStatus) => void): Promise<() => void>;
}

export const tauriJira: JiraApi = {
  status: () => unwrap(commands.jiraStatus()),
  connect: (site, email, token) => unwrap(commands.jiraConnect(site, email, token)),
  disconnect: () => unwrap(commands.jiraDisconnect()),
  refreshProjects: () => unwrap(commands.jiraRefreshProjects()),
  setProject: (id, choice) => unwrap(commands.jiraSetProject(id, choice)),
  setStatus: (jiraStatusId, statusId) => unwrap(commands.jiraSetStatus(jiraStatusId, statusId)),
  setInterval: (minutes) => unwrap(commands.jiraSetInterval(minutes)),
  syncNow: () => unwrap(commands.jiraSyncNow()),
  issueTypes: (projectKey) => unwrap(commands.jiraIssueTypes(projectKey)),
  sendTask: (taskId, projectKey, issueTypeId) =>
    unwrap(commands.jiraSendTask(taskId, projectKey, issueTypeId)),
  onSynced: (handler) => events.jiraSynced.listen((event) => handler(event.payload)),
};

/**
 * Attachment content and the OS around it (ADR 011). Storing content is not a data edit:
 * the attachment row is then created through `execute`.
 */
export interface FilesApi {
  /** Copies a file from disk into the attachment folder. */
  storeFile(path: string): Promise<StoredUpload>;
  /** Stores pasted bytes (base64). */
  storeData(name: string, mime: string, base64: string): Promise<StoredUpload>;
  /** Opens the attachment in its default app. */
  open(id: string): Promise<void>;
  /** Asks where to save a copy, then writes it. Resolves false when cancelled. */
  saveCopy(id: string, name: string): Promise<boolean>;
  /** Opens an http(s)/mailto link outside the app. */
  openUrl(url: string): Promise<void>;
  /** Asks for files to attach; empty when cancelled. */
  pickFiles(): Promise<string[]>;
  /** URL the webview loads the attachment from. */
  url(id: string): string;
  /** URL of a team member's picture, by its hash (ADR 047); 404 until its file arrives. */
  pictureUrl?(hash: string): string;
}

export const tauriFiles: FilesApi = {
  storeFile: (path) => unwrap(commands.storeFile(path)),
  storeData: (name, mime, base64) => unwrap(commands.storeData(name, mime, base64)),
  open: async (id) => {
    await unwrap(commands.openAttachment(id));
  },
  saveCopy: async (id, name) => {
    const path = await save({ defaultPath: name });
    if (!path) return false;
    await unwrap(commands.saveAttachment(id, path));
    return true;
  },
  openUrl: async (url) => {
    await unwrap(commands.openUrl(url));
  },
  pickFiles: async () => {
    const picked = await open({ multiple: true, directory: false });
    if (!picked) return [];
    return Array.isArray(picked) ? picked : [picked];
  },
  url: (id) => convertFileSrc(id, "tm"),
  pictureUrl: (hash) => convertFileSrc(`member-picture/${hash}`, "tm"),
};

export const tauriApi: Api = {
  snapshot: () => unwrap(commands.snapshot()),
  execute: (list, space) => unwrap(commands.execute(list, space ?? null)),
  teamSnapshot: () => unwrap(commands.teamSnapshot()),
  shareProject: (projectId) => unwrap(commands.shareProject(projectId)),
  shareBoard: (boardId, projectIds) => unwrap(commands.shareBoard(boardId, projectIds)),
  teamNotices: (after, limit) => unwrap(commands.teamNotices(after, limit)),
  undo: () => unwrap(commands.undo()),
  redo: () => unwrap(commands.redo()),
  search: (text, limit) => unwrap(commands.search(text, limit)),
  taskActivity: (taskId, limit) => unwrap(commands.taskActivity(taskId, limit)),
  parseCapture: (text, today) => unwrap(commands.parseCapture(text, today)),
  transcript: (meetingId) => unwrap(commands.meetingTranscript(meetingId)),
  searchTranscripts: (text, limit) => unwrap(commands.searchTranscripts(text, limit)),
  searchNotes: (text, limit) => unwrap(commands.searchNotes(text, limit)),
  searchBoards: (text, limit) => unwrap(commands.searchBoards(text, limit)),
  boardElements: (boardId) => unwrap(commands.boardElements(boardId)),
  boardsShowing: (refId) => unwrap(commands.boardsShowing(refId)),
  boardChanges: (boardId, afterSeq) => unwrap(commands.boardChanges(boardId, afterSeq)),
  onChanged: (handler) => events.storeChanged.listen((event) => handler(event.payload)),
  files: tauriFiles,
  calendar: tauriCalendar,
  jira: tauriJira,
  sync: tauriSync,
  agents: tauriAgents,
  live: tauriLive,
};
