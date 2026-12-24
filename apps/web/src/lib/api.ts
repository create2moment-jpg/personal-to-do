import type { PictureReadingOut, SpeechStatusOut } from "./api.gen";
import { askInOrder, lockWasClosed, lockWasOpen } from "./lockOrder";
import { sendLockSignal } from "./lockSignal";
import { RESTORED_MESSAGE, isRestored } from "./restoreGuard";
import type {
  UpdateJob,
  UpdateStatus,
  NoteLine,
  OpenPoints,
  Marks,
  Minutes,
  MinutesSummary,
  PointRef,
  PointTask,
  MeetingPage,
  TaskRef,
  Crumb,
  Rollup,
  TaskKind,
  AssistantAnswer,
  AssistantSource,
  AssistantStatus,
  DayPlanProposal,
  Trends,
  DueReview,
  Review,
  ReviewDraft,
  ReviewKind,
  ReviewSection,
  Skill,
  SkillMatrix,
  Goal,
  GoalHorizon,
  GoalTree,
  RecurrenceRule,
  SeriesPlan,
  AiConfigState,
  AiTestReport,
  LlmConfig,
  CareerMatrix,
  EvidenceSuggestion,
  Expectation,
  Fact,
  FactRun,
  FactStatus,
  DocHit,
  DocumentDetail,
  DocumentInfo,
  AiStatus,
  BackupStatus,
  CopyStatus,
  SyncedFolders,
  RestoreResult,
  Book,
  BookNode,
  Improvement,
  NodeKind,
  Page,
  PromptVersion,
  IcsImportResult,
  Meeting,
  MeetingSeries,
  Named,
  Sprint,
  SprintSummary,
  TimeInsights,
  Week,
  WeeklyPlan,
  WeekReview,
  WorkspaceSettings,
  CapturePreview,
  CaptureResult,
  Health,
  NoteConnections,
  NoteGraphData,
  WorkflowRun,
  DayTimeline,
  TimeboxProposal,
  ImproveEvent,
  DailyPlan,
  DailyReview,
  Note,
  NoteKind,
  NoteSummary,
  NoteVersion,
  Project,
  SearchFound,
  SearchHit,
  SearchWords,
  Snippet,
  Task,
  TaskStatus,
  Today,
} from "./types";
import type { AddedLineOut, BoardOriginOut, DrawingOut, NoteLineIn, NoteLinePlanOut, NoteLineUndoIn, NoteLineUndoneOut } from "./api.gen";
import type { BoardItem, BoardMeta, CardRef, DeletedBoard, SketchItem } from "./board";
import type { ChangesResult } from "./boardSync";
import type { BoardVersionSpaceOut, LookOut, RemovedOut, SpaceOut, StoredIn } from "./api.gen";
import type { BoardVersion, Keep } from "./boardVersions";
import type { LockStatus } from "./lock";
import { friendlyMessage } from "./errors";
import { apiFetch } from "./bind";
import { wellFormed } from "./titleFit";

/** What a vault import did (or, for a preview, would do). */
export interface ImportReport {
  created: string[];
  updated: string[];
  skipped: string[];
  renamed: string[];
  /** Edited here after the file was exported: left as they are. */
  kept_local: string[];
  /** Both sides differ and the file has no date to tell which is newer. */
  conflicts: string[];
  errors: string[];
  /** Projects and areas that are made because notes in the vault live there. */
  places: string[];
  attachments_skipped: number;
  attachments_imported: number;
  dry_run: boolean;
}

export class ApiError extends Error {
  /** Set on a 409 from a board save: the items as they are on the server now. */
  conflicts?: { id: string; current: BoardItem }[];
  /** The name of the server's error (several share one status). */
  code?: string;
  constructor(
    public status: number,
    message: string,
  ) {
    super(message);
  }
}

export async function apiError(res: Response): Promise<ApiError> {
  let message = res.statusText;
  let code: string | undefined;
  try {
    const data = (await res.json()) as { detail?: unknown; error?: unknown };
    if (typeof data.error === "string") code = data.error;
    if (typeof data.detail === "string") message = data.detail;
    else if (Array.isArray(data.detail)) message = data.detail.map((d: { msg: string }) => d.msg).join("; ");
  } catch {
    /* non-JSON error body */
  }
  if (res.status === 401) message = "Your session with the local app expired — reload the page.";
  return Object.assign(new ApiError(res.status, friendlyMessage(message)), code ? { code } : {});
}

/** POST that answers newline-delimited JSON events; calls onEvent for each one. */
export async function streamEvents<E>(path: string, body: unknown, onEvent: (e: E) => void, signal?: AbortSignal): Promise<void> {
  const res = await apiFetch(path, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body), signal });
  if (!res.ok) throw await apiError(res);
  if (!res.body) throw new ApiError(500, "the local app sent no answer");
  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buf = "";
  for (;;) {
    const { done, value } = await reader.read();
    buf += decoder.decode(value, { stream: !done });
    let nl: number;
    while ((nl = buf.indexOf("\n")) >= 0) {
      const line = buf.slice(0, nl).trim();
      buf = buf.slice(nl + 1);
      if (line) onEvent(JSON.parse(line) as E);
    }
    if (done) break;
  }
  if (buf.trim()) onEvent(JSON.parse(buf) as E);
}

export interface TrashPage<T> {
  items: T[];
  total: number;
  /** The server's time for this list: sent back as `until` when emptying, so nothing deleted later is removed. */
  snapshot: string;
}
/** What an Empty trash did: `skipped` were deleted after the list was made and stay in the trash. */
export interface EmptyResult {
  removed: number;
  skipped: number;
}
export interface TrashedNode {
  id: string;
  book_id: string;
  kind: string;
  title: string;
  deleted_at: string;
}

/** What was typed over, for each field that is sent: the server refuses (409) a save over a newer text. */
export type Based<T> = T & { base?: Partial<T> } & Partial<SaveKeys>;
/** `save_key`: this save's own, so that one sent twice is known (409, AlreadySavedError) however much later; `earlier_keys`: saves of the same typing whose answer never came. */
export interface SaveKeys {
  save_key: string;
  earlier_keys: string[];
}

/** A `keepalive` request outlives its page, but the browser refuses one over 64 KB (bytes, all of them together). A bigger
 *  one goes without: if the page is gone too soon, the copy kept in this browser is offered at the next start. */
export const KEEPALIVE_BYTES = 60_000;

export async function request<T>(method: string, path: string, body?: unknown, keepalive = false, asksToUnlock = method !== "GET", signal?: AbortSignal): Promise<T> {
  // Unlocking and locking change no data: closing must always work, and after a restore unlocking is how held text of a
  // locked note is read (components/RestoredHeld).
  if (method !== "GET" && isRestored() && !path.startsWith("/api/backup") && path !== "/api/lock/unlock" && path !== "/api/lock/lock") throw new Error(RESTORED_MESSAGE);
  const json = body === undefined ? undefined : JSON.stringify(body, (_k, v) => (typeof v === "string" ? wellFormed(v) : v)); // a lone half of an emoji cannot be stored: it never goes out
  const res = await apiFetch(path, {
    method,
    headers: json === undefined ? undefined : { "Content-Type": "application/json" },
    body: json,
    signal,
    keepalive: keepalive && (json === undefined || new TextEncoder().encode(json).length < KEEPALIVE_BYTES),
  });
  if (!res.ok) {
    const err = await apiError(res);
    // Changing locked content: ask for the password (reads show a locked panel instead).
    if (res.status === 423 && asksToUnlock) window.dispatchEvent(new CustomEvent("ppos-unlock-ask", { detail: err.message }));
    throw err;
  }
  if (method !== "GET" && SEARCHED.test(path) && typeof window !== "undefined") window.dispatchEvent(new Event(WROTE_EVENT));
  return res.status === 204 ? (undefined as T) : ((await res.json()) as T);
}
/** Something that search can find was stored from this page: an open search asks again. */
export const WROTE_EVENT = "ppos:wrote";
const SEARCHED = /^\/api\/(?:notes|note-lines|tasks|boards|book|meetings|capture)\b(?!\/preview)/;

export interface TaskListParams {
  status?: TaskStatus | TaskStatus[];
  unscheduled?: boolean;
  project_id?: string;
  parent_id?: string;
  /** Not a step of another task: containers (initiative, epic, story) included. */
  top_level?: boolean;
  /** What can be planned: top level, and a container only when it is scheduled directly. */
  plannable?: boolean;
  kind?: TaskKind | TaskKind[];
  tag?: string;
  /** Search text matched against title and tags on the server; a leading # means tag. */
  q?: string;
  /** Only tasks completed at or after this ISO instant. */
  completed_since?: string;
  order?: "priority" | "due" | "newest";
  limit?: number;
  offset?: number;
}

function taskQs(params: TaskListParams): string {
  const p = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) {
    if (v === undefined || v === null || v === "") continue;
    if (Array.isArray(v)) for (const x of v) p.append(k, String(x));
    else p.set(k, String(v));
  }
  const s = p.toString();
  return s ? `?${s}` : "";
}

const qs = (params: Record<string, string | number | boolean | undefined | null>) => {
  const p = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) if (v !== undefined && v !== null) p.set(k, String(v));
  const s = p.toString();
  return s ? `?${s}` : "";
};

/** What the server needs to undo one task of a week roll-over (opaque to the page). */
export type RollOverUndoItem = Record<string, unknown>;

/** What a day roll-over did; its ``undo`` goes to ``undoRollOverWeek`` (same changed-since protection). */
export interface DayRollOverResult {
  target: string;
  tasks: Task[];
  moved: number;
  held: number;
  past_due: number;
  undo: RollOverUndoItem[];
}

export const PURGE_CHUNK = 500;
/** `note_id`: the note that holds the line now (written to, or the locked copy). */
export type PutAway = { state: "arrived" | "kept" | "waiting"; note_id: string | null };

export const api = {
  today: (day?: string) => request<Today>("GET", `/api/today${qs({ day })}`),
  updateDay: (day: string, changes: Based<Partial<Pick<DailyPlan, "objective" | "capacity_minutes" | "top_priority_ids" | "capacity_mode">>>, keepalive = false) =>
    request<DailyPlan>("PATCH", `/api/days/${day}`, changes, keepalive),
  saveReview: (day: string, changes: Based<Partial<DailyReview> & { complete?: boolean }>, keepalive = false) =>
    request<DailyPlan>("PUT", `/api/days/${day}/review`, changes, keepalive),
  reviewDraft: (day: string) =>
    request<{ completed: string[]; unfinished: string; blockers: string; tomorrow_first_task: string }>(
      "GET",
      `/api/days/${day}/review-draft`,
    ),
  rollOver: (day: string) => request<DayRollOverResult>("POST", `/api/days/${day}/roll-over`, {}),
  journal: (day: string) => request<Note>("POST", `/api/days/${day}/journal`),

  tasks: (params: TaskListParams = {}) => request<Task[]>("GET", `/api/tasks${taskQs(params)}`),
  taskCount: (params: TaskListParams = {}) => request<{ total: number }>("GET", `/api/tasks/count${taskQs({ ...params, limit: undefined, offset: undefined, order: undefined })}`),
  blockedIds: () => request<string[]>("GET", "/api/tasks/blocked-ids"),
  roadmap: (loose: boolean) => request<Task[]>("GET", `/api/tasks/roadmap${loose ? "?loose=true" : ""}`),
  rollups: () => request<Record<string, Rollup>>("GET", "/api/tasks/rollups"),
  trails: () => request<Record<string, Crumb[]>>("GET", "/api/tasks/trails"),
  dependencies: (id: string) => request<string[]>("GET", `/api/tasks/${id}/dependencies`),
  dependents: (id: string) => request<string[]>("GET", `/api/tasks/${id}/dependents`),
  addDependency: (id: string, dependsOn: string) => request<void>("PUT", `/api/tasks/${id}/dependencies/${dependsOn}`),
  removeDependency: (id: string, dependsOn: string) => request<void>("DELETE", `/api/tasks/${id}/dependencies/${dependsOn}`),
  task: (id: string) => request<Task>("GET", `/api/tasks/${id}`),
  /** How the tasks tied to lines of a note are; a hundred a call, so the address stays short. */
  taskRefs: async (ids: string[]) => {
    const calls = [];
    for (let i = 0; i < ids.length; i += 100) calls.push(request<TaskRef[]>("GET", `/api/tasks/refs?ids=${ids.slice(i, i + 100).join(",")}`));
    return (await Promise.all(calls)).flat();
  },
  taskNotes: (id: string) => request<NoteLine[]>("GET", `/api/tasks/${id}/notes`),
  openPoints: (person?: string) => request<OpenPoints>("GET", `/api/notes/points${person ? `?person=${encodeURIComponent(person)}` : ""}`),
  noteMarks: () => request<Marks>("GET", "/api/notes/marks"),
  markDone: (body: PointRef & { kind: "question" | "follow up"; done: boolean }) => request<{ rev: number }>("POST", "/api/notes/marks/done", body),
  tickPoint: (ref: PointRef) => request<{ rev: number }>("POST", "/api/notes/points/tick", ref),
  taskForPoint: (ref: PointRef) => request<PointTask>("POST", "/api/notes/points/task", ref),
  undoTaskForPoint: (made: { note_id: string; task_id: string; rev: number; version: number }) => request<{ rev: number }>("POST", "/api/notes/points/task/undo", made),
  createTask: (data: Partial<Task> & { title: string }) => request<Task>("POST", "/api/tasks", data),
  updateTask: (id: string, changes: Based<Partial<Task> & { unschedule?: boolean }>, keepalive = false) => request<Task>("PATCH", `/api/tasks/${id}`, changes, keepalive),
  moveTask: (id: string, move: { status?: TaskStatus; scheduled_date?: string; unschedule?: boolean; position?: number }) =>
    request<Task>("POST", `/api/tasks/${id}/move`, move),
  withoutEstimate: () => request<{ count: number }>("GET", "/api/tasks/without-estimate"),
  giveDefaultEstimate: () => request<{ minutes: number; ids: string[]; items: { id: string; stamp: string }[] }>("POST", "/api/tasks/default-estimate"),
  undoDefaultEstimate: (minutes: number, items: { id: string; stamp: string }[]) => request<{ restored: number }>("POST", "/api/tasks/default-estimate/undo", { minutes, items }),
  deleteTask: (id: string) => request<void>("DELETE", `/api/tasks/${id}`),
  restoreTask: (id: string) => request<Task>("POST", `/api/tasks/${id}/restore`),
  /** One page of the trash: `roots` = what you deleted (subtasks go with their parent), `total` = every row, what Empty removes. */
  trash: (limit = 50) => request<{ items: Task[]; roots: number; total: number; snapshot: string }>("GET", `/api/tasks/trash${qs({ limit })}`),
  purgeTask: (id: string, deletedAt?: string | null) => request<void>("DELETE", `/api/tasks/trash/${id}${qs({ deleted_at: deletedAt })}`),
  /** Removes what the list showed: `until` = its `snapshot`, `expect` = its `total`. The server refuses (409, nothing changes) when the trash no longer holds exactly that, and keeps (`skipped`) whatever was deleted after the list. */
  emptyTrash: (until: string, expect: number) => request<EmptyResult>("DELETE", `/api/tasks/trash${qs({ until, expect })}`),

  notes: (params: { kind?: NoteKind; tag?: string; starred?: boolean } = {}) => request<NoteSummary[]>("GET", `/api/notes${qs(params)}`),
  noteTags: () => request<{ tag: string; count: number }[]>("GET", "/api/notes/tags"),
  starNote: (id: string, starred: boolean) => request<Note>(starred ? "PUT" : "DELETE", `/api/notes/${id}/star`),
  note: (id: string) => request<Note>("GET", `/api/notes/${id}`),
  createNote: (data: Partial<Note> & { copy_label?: string; client_key?: string; locked?: boolean }) => request<Note>("POST", "/api/notes", data),
  noteTitles: () => request<{ id: string; title: string; kind: string; updated_at: string }[]>("GET", "/api/notes/titles"),
  noteConnections: (id: string) => request<NoteConnections>("GET", `/api/notes/${id}/connections`),
  noteGraph: (focus?: string, depth = 1) => request<NoteGraphData>("GET", `/api/notes/graph${focus ? `?note=${encodeURIComponent(focus)}&depth=${depth}` : ""}`),
  linkMention: (noteId: string, sourceId: string) => request<Note>("POST", `/api/notes/${noteId}/link-mention`, { source_id: sourceId }),
  noteFromTemplate: (templateId: string, title = "") => request<Note>("POST", "/api/notes/from-template", { template_id: templateId, title }),
  /** `base_rev` is the revision the edit is based on (a stale one is refused with 409); `snapshot` closes the version window. */
  updateNote: (id: string, changes: Partial<Note> & { snapshot?: boolean; base_rev?: number | null; reason?: string; keep_stored?: boolean }, keepalive = false) =>
    request<Note>("PATCH", `/api/notes/${id}`, changes, keepalive),
  /** Moves the note to the trash (kept until you empty it). `ifEmpty`: only while it is still empty and untitled. */
  deleteNote: (id: string, ifEmpty = false) => request<void>("DELETE", `/api/notes/${id}${ifEmpty ? "?if_empty=true" : ""}`),
  deletedNotes: (o: { limit?: number; ids?: string[] } = {}) =>
    request<TrashPage<{ id: string; title: string; deleted_at: string; locked?: boolean }>>("GET", `/api/notes/trash${qs({ limit: o.limit, ids: o.ids?.join(",") })}`),
  restoreDeletedNote: (id: string) => request<Note>("POST", `/api/notes/trash/${id}/restore`),
  emptyNoteTrash: (until: string, expect: number) => request<EmptyResult>("DELETE", `/api/notes/trash${qs({ until, expect })}`),
  purgeDeletedNote: (id: string, deletedAt?: string) => request<void>("DELETE", `/api/notes/trash/${id}${qs({ deleted_at: deletedAt })}`),
  /** Store a picture pasted or dropped into a note; the url goes into the note as ![](url). */
  uploadNoteImage: async (file: Blob, noteId?: string, upload?: string) => {
    // the note it goes into: a picture for a locked note is stored encrypted from the start
    const res = await apiFetch(`/api/notes/attachments${qs({ note_id: noteId, upload })}`, { method: "POST", body: file });
    if (!res.ok) throw await apiError(res);
    return (await res.json()) as { name: string; url: string };
  },
  /** The note an upload was for, made only after it. */
  claimUpload: (upload: string, noteId: string) => request<void>("POST", "/api/pictures/claim", { upload, owner_id: noteId }),
  uploadNoteFile: async (file: File, noteId?: string) => {
    // any file to keep with a note; only the ending of its name is used
    const res = await apiFetch(`/api/notes/attachments${qs({ note_id: noteId, filename: file.name.slice(-200) || "file" })}`, { method: "POST", body: file });
    if (!res.ok) throw await apiError(res);
    return (await res.json()) as { name: string; url: string };
  },
  versions: (id: string) => request<NoteVersion[]>("GET", `/api/notes/${id}/versions`),
  restoreVersion: (id: string, v: number) => request<Note>("POST", `/api/notes/${id}/versions/${v}/restore`),

  projects: () => request<Project[]>("GET", "/api/projects"),
  allProjects: () => request<Project[]>("GET", "/api/projects?include_archived=true"),
  createProject: (data: { name: string; area?: string; description?: string; color?: string; emoji?: string | null }) =>
    request<Project>("POST", "/api/projects", data),

  settings: () => request<WorkspaceSettings>("GET", "/api/settings"),
  speechStatus: () => request<SpeechStatusOut>("GET", "/api/speech"),
  speechTest: () => request<{ seconds: number }>("POST", "/api/speech/test", {}),
  /** The sound goes in the body of this one request and is kept nowhere. */
  speechText: async (wav: Blob, into: { noteId?: string; boardId?: string }, signal: AbortSignal) => {
    const res = await apiFetch(`/api/speech/text${qs({ note_id: into.noteId, board_id: into.boardId })}`, { method: "POST", body: wav, signal });
    if (!res.ok) throw await apiError(res);
    return (await res.json()) as { text: string };
  },
  pictureReading: () => request<PictureReadingOut>("GET", "/api/pictures/reading"),
  readPicture: (folder: "note-files" | "boards", name: string) => request<{ words: number }>("POST", "/api/pictures/read", { folder, name }),
  updateSettings: (changes: Partial<WorkspaceSettings> & { expected_layouts_rev?: string }) => request<WorkspaceSettings>("PATCH", "/api/settings", changes),

  sprints: () => request<Sprint[]>("GET", "/api/sprints"),
  currentSprint: () => request<Sprint | null>("GET", "/api/sprints/current"),
  createSprint: (data: Partial<Sprint>) => request<Sprint>("POST", "/api/sprints", data),
  updateSprint: (id: string, changes: Based<Partial<Sprint>>, keepalive = false) => request<Sprint>("PATCH", `/api/sprints/${id}`, changes, keepalive),
  deleteSprint: (id: string) => request<void>("DELETE", `/api/sprints/${id}`),
  startSprint: (id: string) => request<Sprint>("POST", `/api/sprints/${id}/start`),
  sprintSummary: (id: string) => request<SprintSummary>("GET", `/api/sprints/${id}/summary`),
  addToSprint: (id: string, task_ids: string[], commitment: "committed" | "stretch" = "committed") =>
    request<Task[]>("POST", `/api/sprints/${id}/tasks`, { task_ids, commitment }),
  removeFromSprint: (taskId: string) => request<Task>("DELETE", `/api/sprints/tasks/${taskId}`),
  completeSprint: (id: string, body: { rollover: "next" | "backlog"; summary?: string; lessons?: string }) =>
    request<{ sprint: Sprint; next_sprint: Sprint | null; rolled_over: number }>("POST", `/api/sprints/${id}/complete`, body),

  week: (day: string) => request<Week>("GET", `/api/weeks/${day}`),
  updateWeek: (day: string, changes: Based<Partial<WeeklyPlan> & { complete_review?: boolean }>, keepalive = false) =>
    request<WeeklyPlan>("PATCH", `/api/weeks/${day}`, changes, keepalive),
  weekReview: (day: string) => request<WeekReview>("GET", `/api/weeks/${day}/review`),
  rollOverWeek: (day: string) => request<{ moved: number; kept_times: number; cleared_times: number; past_due: number; spread: number; held?: number; kept_routines?: string[]; target?: "this_week" | "next_week"; undo?: RollOverUndoItem[] }>("POST", `/api/weeks/${day}/roll-over`),
  undoRollOverWeek: (items: RollOverUndoItem[]) => request<{ restored: number; skipped: number }>("POST", "/api/weeks/roll-over/undo", { items }),

  meetings: (start: string, end: string) => request<Meeting[]>("GET", `/api/meetings${qs({ start, end })}`),
  logCall: (data: { title?: string; people: string[]; topic?: string | null; start_at: string; minutes: number; note?: string; rating?: number | null; kind?: "call" | "meeting" }) =>
    request<Meeting>("POST", "/api/meetings", data),
  meeting: (id: string) => request<Meeting>("GET", `/api/meetings/${id}`),
  updateMeeting: (id: string, changes: Partial<Omit<Meeting, "people">> & { people?: string[]; minutes?: number; clear_status?: boolean; base?: { note: string } }) =>
    request<Meeting>("PATCH", `/api/meetings/${id}`, changes),
  deleteMeeting: (id: string) => request<void>("DELETE", `/api/meetings/${id}`),
  meetingSeries: () => request<MeetingSeries[]>("GET", "/api/meeting-series"),
  scheduleMeeting: (body: { title: string; day: string; start_time: string; minutes: number; people: string[]; topic: string | null; location: string | null; kind: "meeting" | "call"; recurrence: RecurrenceRule | null; note?: string }) =>
    request<{ meeting?: Meeting; series_key?: string; cadence?: string; title?: string }>("POST", "/api/meetings/schedule", body),
  editSeriesPlan: (key: string, changes: Partial<Omit<SeriesPlan, "first_day">> & { title?: string }) =>
    request<{ series_key: string; cadence: string; title: string; kept: number }>("PATCH", `/api/meeting-series/${encodeURIComponent(key)}/plan`, changes),
  restoreMeeting: (id: string) => request<Meeting>("POST", `/api/meetings/${id}/restore`),
  endSeries: (key: string) => request<{ removed: number; kept: number }>("DELETE", `/api/meeting-series/${encodeURIComponent(key)}`),
  openMeetingNote: (id: string, how: { deleted?: "restore" | "new"; use?: string } = {}) => request<{ note_id: string; deleted: boolean }>("POST", `/api/meetings/${id}/note`, how),
  takeMeetingBox: (noteId: string) => request<void>("POST", `/api/notes/${noteId}/meeting/take-box`),
  minutes: (noteId: string) => request<Minutes | null>("GET", `/api/notes/${noteId}/minutes`),
  minutesSummary: (noteId: string, signal?: AbortSignal) => request<MinutesSummary>("POST", `/api/notes/${noteId}/minutes/summary`, undefined, false, true, signal),
  meetingPage: (noteId: string) => request<MeetingPage | null>("GET", `/api/notes/${noteId}/meeting`),
  updateSeries: (key: string, changes: Based<Partial<Pick<MeetingSeries, "default_status" | "rating" | "notes" | "template_id">> & { topic?: string | null; people?: string[] }>, keepalive = false) =>
    request<unknown>("PATCH", `/api/meeting-series/${encodeURIComponent(key)}`, changes, keepalive),
  importCalendar: (filename: string, content: string, remove_missing = false) => request<IcsImportResult>("POST", "/api/calendar/import", { filename, content, remove_missing }),
  lastImport: () => request<{ filename: string; imported_at: string; events: number; series: number } | null>("GET", "/api/calendar/last-import"),
  people: () => request<Named[]>("GET", "/api/people"),
  topics: () => request<Named[]>("GET", "/api/topics"),
  insights: (days: number) => request<TimeInsights>("GET", `/api/insights/time${qs({ days })}`),

  books: () => request<Book[]>("GET", "/api/books"),
  createBook: (data: { title: string; emoji?: string | null }) => request<Book>("POST", "/api/books", data),
  updateBook: (id: string, changes: Partial<Book>) => request<Book>("PATCH", `/api/books/${id}`, changes),
  deleteBook: (id: string) => request<void>("DELETE", `/api/books/${id}`),
  bookTree: (id: string) => request<{ book: Book; nodes: BookNode[] }>("GET", `/api/books/${id}/tree`),
  /** `copy_label`: the server numbers the title ("Title (label)", "Title (label 2)"…), so two copies never share one. `client_key`: a retry of the same copy returns the first one instead of making another. */
  createNode: (data: { book_id: string; kind: NodeKind; title?: string; parent_id?: string | null; body?: string; emoji?: string | null; copy_label?: string; client_key?: string }) =>
    request<Page>("POST", "/api/book-nodes", data),
  /** One book's deleted pages (`orphaned`: those of books that no longer exist), a page at a time; `ids` looks entries up in any book. */
  deletedNodes: (o: { bookId?: string; orphaned?: boolean; limit?: number; ids?: string[] }) =>
    request<TrashPage<TrashedNode>>("GET", `/api/book-trash${qs({ book_id: o.bookId, orphaned: o.orphaned, limit: o.limit, ids: o.ids?.join(",") })}`),
  restoreDeletedNode: (id: string) => request<Page>("POST", `/api/book-trash/${id}/restore`),
  /** Empties ONE book's trash (or the orphaned entries); `expect` = the total the list showed. */
  emptyBookTrash: (o: { bookId?: string; orphaned?: boolean; until: string; expect: number }) =>
    request<EmptyResult>("DELETE", `/api/book-trash${qs({ book_id: o.bookId, orphaned: o.orphaned, until: o.until, expect: o.expect })}`),
  purgeDeletedNode: (id: string, deletedAt?: string) => request<void>("DELETE", `/api/book-trash/${id}${qs({ deleted_at: deletedAt })}`),
  node: (id: string) => request<Page>("GET", `/api/book-nodes/${id}`),
  /** Is the page there, in the trash (itself, or inside a deleted chapter: `root_*` is what brings it back) or gone? Always answers 200, so asking again and again leaves no 404 in the console. */
  nodeState: (id: string) =>
    request<{ state: "live" | "trashed" | "gone"; id: string; title?: string; kind?: string; book_id?: string; root_id?: string; root_kind?: string; root_title?: string }>("GET", `/api/book-nodes/${id}/state`),
  /** `base_rev` is the revision the edit is based on (a stale one is refused with 409); null/absent overwrites on purpose. */
  updateNode: (id: string, changes: Partial<Pick<Page, "title" | "emoji" | "body" | "tags" | "rating">> & { base_rev?: number | null; keep_stored?: boolean }, keepalive = false) =>
    request<Page>("PATCH", `/api/book-nodes/${id}`, changes, keepalive),
  moveNode: (id: string, parent_id: string | null, position?: number) =>
    request<Page>("POST", `/api/book-nodes/${id}/move`, { parent_id, position }),
  deleteNode: (id: string) => request<void>("DELETE", `/api/book-nodes/${id}`),
  pageVersions: (id: string) => request<PromptVersion[]>("GET", `/api/book-nodes/${id}/versions`),
  snapshotPage: (id: string, note = "") => request<PromptVersion>("POST", `/api/book-nodes/${id}/snapshot${note ? `?note=${encodeURIComponent(note)}` : ""}`),
  restorePage: (id: string, v: number) => request<Page>("POST", `/api/book-nodes/${id}/versions/${v}/restore`),
  usePage: (id: string, values: Record<string, string>, body?: string) =>
    request<{ text: string }>("POST", `/api/book-nodes/${id}/use`, { values, body }),
  improvePage: (id: string, style: string, body?: string) => request<Improvement>("POST", `/api/book-nodes/${id}/improve`, { style, body }),
  improvePageStream: (id: string, style: string, body: string | undefined, onEvent: (e: ImproveEvent) => void, signal?: AbortSignal) =>
    streamEvents<ImproveEvent>(`/api/book-nodes/${id}/improve/stream`, { style, body }, onEvent, signal),
  explainChanges: (original: string, improved: string) => request<{ notes: string[]; model: string }>("POST", "/api/book/explain-changes", { original, improved }),
  calendarMonth: (month: string) => request<{ day: string; meetings: number; planned: number; due: number; done: number }[]>("GET", `/api/calendar/month/${month}`),
  peopleOverview: () => request<PersonRow[]>("GET", "/api/people-overview"),
  addPerson: (name: string, role = "") => request<PersonRow>("POST", "/api/people-overview", { name, role }),
  person: (id: string) => request<PersonDetail>("GET", `/api/people-overview/${id}`),
  updatePerson: (id: string, changes: Based<{ name?: string; role?: string; talking_points?: string }>, keepalive = false) =>
    request<void>("PATCH", `/api/people-overview/${id}`, changes, keepalive),
  deletePerson: (id: string) => request<{ undo: string }>("DELETE", `/api/people/${id}`),
  undoDeletePerson: (token: string) => request<{ id: string; name: string }>("POST", `/api/people/undo-delete/${token}`),
  backups: () => request<BackupStatus>("GET", "/api/backup"),
  backUpNow: (passphrase?: string) => request<BackupStatus & { created: string }>("POST", "/api/backup", { passphrase: passphrase || null }),
  setAutoBackup: (enabled: boolean, keep: number, confirm_prune = false) => request<BackupStatus>("PUT", "/api/backup/auto", { enabled, keep, confirm_prune }),
  deletePreviousCopy: (name: string) => request<BackupStatus>("DELETE", `/api/backup/previous/${encodeURIComponent(name)}`),
  cleanSafetyBackups: (names: string[]) => request<BackupStatus>("POST", "/api/backup/safety/clean", { confirm: true, names }),
  deleteBackup: (name: string) => request<BackupStatus>("DELETE", `/api/backup/file/${encodeURIComponent(name)}`),
  checkPreviousCopy: (name: string) => request<{ checked_backup: string | null }>("GET", `/api/backup/previous/${encodeURIComponent(name)}/check`),
  putBackPreviousCopy: (name: string) => request<RestoreResult>("POST", `/api/backup/previous/${encodeURIComponent(name)}/put-back`, { confirm: true }),
  backupCopy: () => request<CopyStatus>("GET", "/api/backup/copy"),
  setUpBackupCopy: (folder: string, passphrase: string, create = false) => request<CopyStatus>("POST", "/api/backup/copy", { folder, passphrase, create }),
  syncedFolders: () => request<SyncedFolders>("GET", "/api/backup/synced-folders"),
  changeBackupCopy: (c: { enabled: boolean; folder: string; keep: number | null; remind_days: number; confirm_delete?: boolean; create?: boolean }) => request<CopyStatus>("PUT", "/api/backup/copy", c),
  runBackupCopy: () => request<CopyStatus>("POST", "/api/backup/copy/run"),
  checkCopyPassphrase: (passphrase: string) => request<{ opens: boolean }>("POST", "/api/backup/copy/check", { passphrase }),
  dismissRestoreNotice: () => request<BackupStatus>("DELETE", "/api/backup/notice"),
  restoreBackup: (name: string, passphrase?: string) => request<RestoreResult>("POST", "/api/backup/restore", { name, passphrase: passphrase || null, confirm: true }),
  restoreUpload: async (file: File, passphrase?: string) => {
    const res = await apiFetch("/api/backup/restore-upload", { method: "POST", body: file, headers: { "X-Confirm-Restore": "yes", ...(passphrase ? { "X-Backup-Passphrase-Encoded": encodeURIComponent(passphrase) } : {}) } });
    if (!res.ok) throw await apiError(res);
    return (await res.json()) as RestoreResult;
  },
  prepTarget: (id: string) => request<{ note_id: string | null }>("GET", `/api/people-overview/${id}/prep-note`),
  prepNote: (id: string) => request<{ id: string; title: string; added: boolean; rev: number; undo: number | null }>("POST", `/api/people-overview/${id}/prep-note`),
  undoPrep: (id: string, made: { note_id: string; rev: number; version: number }) => request<{ rev: number }>("POST", `/api/people-overview/${id}/prep-note/undo`, made),
  habits: () => request<HabitRow[]>("GET", "/api/habits"),
  addHabit: (name: string, cadence = "daily") => request<HabitRow>("POST", "/api/habits", { name, cadence }),
  checkHabit: (id: string, done: boolean) => request<void>("POST", `/api/habits/${id}/check`, { done }),
  archiveHabit: (id: string) => request<void>("POST", `/api/habits/${id}/archive`),
  checklists: () => request<ChecklistRow[]>("GET", "/api/checklists"),
  checklistStarters: () => request<ChecklistRow[]>("POST", "/api/checklists/starters"),
  saveChecklist: (name: string, lines: string, id?: string) => (id ? request<ChecklistRow>("PUT", `/api/checklists/${id}`, { name, lines }) : request<ChecklistRow>("POST", "/api/checklists", { name, lines })),
  deleteChecklist: (id: string) => request<void>("DELETE", `/api/checklists/${id}`),
  applyChecklist: (id: string, day: string | null, title = "") => request<Task>("POST", `/api/checklists/${id}/apply`, { day, title }),
  boards: () => request<BoardMeta[]>("GET", "/api/boards"),
  boardTemplates: () => request<Record<string, string>>("GET", "/api/boards/templates"),
  boardTemplateSketches: () => request<{ templates: Record<string, SketchItem[]> }>("GET", "/api/boards/templates/sketches"),
  boardSketch: (id: string) => request<{ items: SketchItem[] }>("GET", `/api/boards/${id}/sketch`),
  searchBoards: (q: string) => request<{ id: string; snippet: string }[]>("GET", `/api/boards/search?q=${encodeURIComponent(q)}`),
  fileBoard: (id: string, changes: { starred?: boolean; project_id?: string | null; area_id?: string | null }) => request<BoardMeta>("PATCH", `/api/boards/${id}/home`, changes),
  boardCopies: (id: string) => request<{ id: string; title: string; is_template: boolean }[]>("GET", `/api/boards/${id}/copies`),
  copyBoard: (id: string, template: boolean) => request<BoardMeta>("POST", `/api/boards/${id}/copy`, { template }),
  createBoard: (data: { title?: string; template?: string; locked?: boolean }) => request<BoardMeta>("POST", "/api/boards", data),
  board: (id: string) => request<{ board: BoardMeta; items: BoardItem[]; refs: Record<string, CardRef> }>("GET", `/api/boards/${id}`),
  updateBoard: (id: string, changes: Based<{ title?: string; emoji?: string | null; viewport?: { x: number; y: number; zoom: number } }>, keepalive = false) => request<BoardMeta>("PATCH", `/api/boards/${id}`, changes, keepalive),
  /** Where the board is looked at, saved by itself: never a reason to open the password box. */
  saveBoardView: (id: string, viewport: { x: number; y: number; zoom: number }) => request<BoardMeta>("PATCH", `/api/boards/${id}`, { viewport }, false, false),
  deleteBoard: (id: string) => request<void>("DELETE", `/api/boards/${id}`),
  deletedBoards: () => request<DeletedBoard[]>("GET", "/api/boards/trash"),
  restoreDeletedBoard: (id: string) => request<BoardMeta>("POST", `/api/boards/trash/${id}/restore`),
  /** Delete boards for good, each only if it is still in the trash with the `deleted_at` that was shown. */
  /** Delete boards for good, exactly as shown, in requests of at most PURGE_CHUNK (the server accepts 1000 at a time). */
  purgeDeletedBoards: async (boards: { id: string; deleted_at: string }[]) => {
    const out = { purged: [] as string[], skipped: [] as string[], failed: null as Error | null, left: 0 };
    for (let n = 0; n < boards.length; n += PURGE_CHUNK) {
      try {
        const r = await request<{ purged: string[]; skipped: string[] }>("POST", "/api/boards/trash/purge", { boards: boards.slice(n, n + PURGE_CHUNK) });
        out.purged.push(...r.purged);
        out.skipped.push(...r.skipped);
      } catch (e) {
        out.failed = e as Error; // what was deleted so far stays deleted: report it
        out.left = boards.length - n;
        break;
      }
    }
    return out;
  },
  boardChanges: async (id: string, upserts: Record<string, unknown>[], deletes: string[], deleteBases: Record<string, string> = {}, keep?: Keep) => {
    if (isRestored()) throw new Error(RESTORED_MESSAGE); // what this page shows is older than what was restored
    const res = await apiFetch(`/api/boards/${id}/changes`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ upserts, deletes, delete_bases: deleteBases, keep }) });
    if (res.status === 409) {
      const data = (await res.json().catch(() => ({}))) as { detail?: string; conflicts?: { id: string; current: BoardItem }[] };
      throw Object.assign(new ApiError(409, data.detail ?? "this board changed elsewhere"), { conflicts: data.conflicts });
    }
    if (!res.ok) {
      const err = await apiError(res);
      if (res.status === 423) window.dispatchEvent(new CustomEvent("ppos-unlock-ask", { detail: err.message }));
      throw err;
    }
    window.dispatchEvent(new Event(WROTE_EVENT));
    return (await res.json()) as ChangesResult;
  },
  boardVersions: (id: string) => request<BoardVersion[]>("GET", `/api/boards/${id}/versions`),
  boardVersion: (id: string, number: number) => request<{ version: BoardVersion; items: BoardItem[]; refs: Record<string, CardRef> }>("GET", `/api/boards/${id}/versions/${number}`),
  keepBoardVersion: (id: string, name: string) => request<BoardVersion>("POST", `/api/boards/${id}/versions`, { name }),
  /** The board as it is now, before one is brought back; that must not go on when this fails. */
  keepBeforeRestore: (id: string) => request<void>("POST", `/api/boards/${id}/versions/before-restore`),
  nameBoardVersion: (id: string, number: number, name: string) => request<BoardVersion>("PATCH", `/api/boards/${id}/versions/${number}`, { name }),
  openBoardVersion: (id: string, number: number) => request<BoardMeta>("POST", `/api/boards/${id}/versions/${number}/open`),
  /** How much the versions of all boards hold; with `before` also those without a name that are older. */
  storage: () => request<SpaceOut>("GET", "/api/storage"),
  unusedFiles: () => request<LookOut>("GET", "/api/storage/unused"),
  removeUnused: (items: StoredIn[]) => request<RemovedOut>("POST", "/api/storage/remove", { items }),
  boardVersionSpace: (before?: string) => request<BoardVersionSpaceOut>("GET", `/api/boards/versions${before ? `?before=${encodeURIComponent(before)}` : ""}`),
  removeBoardVersions: (before: string) => request<{ removed: number }>("POST", "/api/boards/versions/remove", { before }),
  boardRevision: (id: string) => request<{ version: number; updated_at: string }>("GET", `/api/boards/${id}/revision`),
  importBoard: async (file: File) => {
    const res = await apiFetch(`/api/boards/import?filename=${encodeURIComponent(file.name)}`, { method: "POST", body: file });
    const data = (await res.json()) as { board: BoardMeta; imported: number; skipped: number; source: string; detail?: unknown };
    if (!res.ok) throw new ApiError(res.status, typeof data.detail === "string" ? data.detail : res.statusText);
    return data;
  },
  /** Always one that was asked for after the last change this page knows of (lib/lockOrder). */
  lockStatus: () => askInOrder(() => request<LockStatus>("GET", "/api/lock")),
  lockSetup: (password: string) => request<LockStatus & { recovery_key: string }>("POST", "/api/lock/setup", { password }).then((s) => (lockWasOpen(), s)),
  unlock: (secret: { password?: string; recovery_key?: string }) => request<LockStatus>("POST", "/api/lock/unlock", secret).then((s) => (lockWasOpen(), s)),
  lockNow: () => request<void>("POST", "/api/lock/lock", undefined, false, true, AbortSignal.timeout(8_000)).then(() => lockWasClosed()),
  /** A person is using the open locked content without reading anything new (presenting). Never unlocks. */
  lockUse: () => askInOrder(() => request<LockStatus>("POST", "/api/lock/use")),
  changeLockPassword: (body: { new_password: string; current_password?: string; recovery_key?: string }) => request<LockStatus>("POST", "/api/lock/password", body).then((s) => (lockWasOpen(), s)),
  setLockIdle: (idle_minutes: number) => request<LockStatus>("PATCH", "/api/lock", { idle_minutes }),
  newDrawing: (noteId: string, client_key: string) => request<DrawingOut>("POST", `/api/notes/${noteId}/drawing`, { client_key }, false, true, AbortSignal.timeout(8000)),
  noteDrawings: (noteId: string) => request<DrawingOut[]>("GET", `/api/notes/${noteId}/drawings`),
  boardOrigin: (id: string) => request<BoardOriginOut>("GET", `/api/boards/${id}/origin`),
  lockNote: (id: string) =>
    request<Note>("POST", `/api/notes/${id}/lock`).then((n) => (sendLockSignal({ type: "item-locked", kind: "note", id }), n)),
  removeNoteLock: (id: string) => request<Note>("DELETE", `/api/notes/${id}/lock`),
  lockBoard: (id: string) =>
    request<BoardMeta>("POST", `/api/boards/${id}/lock`).then((b) => (sendLockSignal({ type: "item-locked", kind: "board", id }), b)),
  removeBoardLock: (id: string) => request<BoardMeta>("DELETE", `/api/boards/${id}/lock`),
  boardImage: async (id: string, file: Blob) => {
    const res = await apiFetch(`/api/boards/${id}/images`, { method: "POST", body: file });
    const data = (await res.json()) as { name?: string; url?: string; detail?: string };
    if (!res.ok) throw new ApiError(res.status, typeof data.detail === "string" ? data.detail : res.statusText);
    return data as { name: string; url: string };
  },
  timeline: (day: string) => request<DayTimeline>("GET", `/api/days/${day}/timeline`),
  timebox: (id: string, day: string, start: string | null) => request<Task>("PUT", `/api/tasks/${id}/timebox`, { day, start }),
  proposeTimeboxes: (day: string) => request<TimeboxProposal>("POST", `/api/days/${day}/timebox/propose`),
  applyTimeboxes: (day: string, items: { task_id: string; start: string | null }[]) => request<Task[]>("POST", `/api/days/${day}/timebox/apply`, { items }),
  workflows: () => request<Record<string, string>>("GET", "/api/workflows"),
  workflowRuns: () => request<WorkflowRun[]>("GET", "/api/workflows/runs"),
  workflowRun: (id: string) => request<WorkflowRun>("GET", `/api/workflows/runs/${id}`),
  workflowSchedules: () => request<Record<string, { enabled: boolean; weekday: number; at_time: string; last_run_on: string | null }>>("GET", "/api/workflows/schedules"),
  setWorkflowSchedule: (workflow: string, s: { enabled: boolean; weekday: number; at_time: string }) => request<void>("PUT", `/api/workflows/schedules/${workflow}`, s),
  runDueWorkflows: () => request<WorkflowRun[]>("POST", "/api/workflows/schedules/run-due"),
  runWorkflow: (workflow: string, params: { day?: string; level?: string } = {}) => request<WorkflowRun>("POST", `/api/workflows/${workflow}/run`, params),
  applyWorkflow: (runId: string, actionIds: string[]) => request<WorkflowRun>("POST", `/api/workflows/runs/${runId}/apply`, { action_ids: actionIds }),
  dismissWorkflow: (runId: string) => request<WorkflowRun>("POST", `/api/workflows/runs/${runId}/dismiss`),
  acceptVersion: (id: string, v: number) => request<Page>("POST", `/api/book-nodes/${id}/versions/${v}/accept`),
  aiStatus: () => request<AiStatus>("GET", "/api/ai/status"),
  aiConfig: () => request<AiConfigState>("GET", "/api/ai/config"),
  applyAiConfig: (body: LlmConfig & { api_key?: string | null; clear_key?: boolean }) => request<AiConfigState>("PUT", "/api/ai/config", body),
  testAiConfig: (body: LlmConfig & { api_key?: string | null }) => request<AiTestReport>("POST", "/api/ai/test", body),

  documents: () => request<DocumentInfo[]>("GET", "/api/documents"),
  document: (id: string) => request<DocumentDetail>("GET", `/api/documents/${id}`),
  updateDocument: (id: string, changes: Based<{ title?: string; kind?: string }>, keepalive = false) => request<DocumentInfo>("PATCH", `/api/documents/${id}`, changes, keepalive),
  deleteDocument: (id: string) => request<void>("DELETE", `/api/documents/${id}`),
  reindexDocument: (id: string) => request<{ queued: number }>("POST", `/api/documents/${id}/reindex`),
  searchDocuments: (q: string) => request<DocHit[]>("GET", `/api/documents/search${qs({ q })}`),
  /** Import a vault; with `dryRun` nothing is written and the result says what would happen. */
  importNotes: async (file: File, opts: { dryRun?: boolean; newer?: "keep" | "copy" | "overwrite" } = {}) => {
    const res = await apiFetch(`/api/notes/import${qs({ filename: file.name, dry_run: opts.dryRun ? "true" : undefined, newer: opts.newer })}`, { method: "POST", body: file });
    const data = (await res.json()) as { detail?: string };
    if (!res.ok) throw new ApiError(res.status, typeof data.detail === "string" ? data.detail : res.statusText);
    return data as unknown as ImportReport;
  },
  uploadDocument: async (file: File, kind: string) => {
    const res = await apiFetch(`/api/documents${qs({ filename: file.name, kind })}`, { method: "POST", body: file });
    const data = (await res.json()) as { document?: DocumentInfo; duplicate?: boolean; detail?: string };
    if (!res.ok) throw new ApiError(res.status, data.detail ?? res.statusText);
    return data as { document: DocumentInfo; duplicate: boolean };
  },

  extractFacts: (docId: string) => request<FactRun>("POST", `/api/documents/${docId}/facts/extract`),
  documentFacts: (docId: string) => request<{ run: FactRun | null; facts: Fact[] }>("GET", `/api/documents/${docId}/facts`),
  facts: (params: { kind?: string; status?: string } = {}) => request<Fact[]>("GET", `/api/facts${qs(params)}`),
  reviewFact: (id: string, changes: { status?: FactStatus; statement?: string; note?: string }) => request<Fact>("PATCH", `/api/facts/${id}`, changes),
  career: () => request<CareerMatrix>("GET", "/api/career"),
  addOwnEvidence: (body: { kind: string; statement: string; detail: string; expectation_id: string | null; skill_id: string | null }) => request<Fact>("POST", "/api/facts/own", body),
  assistantStatus: () => request<AssistantStatus>("GET", "/api/assistant/status"),
  assistantIndex: () => request<AssistantStatus>("POST", "/api/assistant/index"),
  assistantSearch: (q: string) => request<{ sources: AssistantSource[]; semantic: boolean }>("GET", `/api/assistant/search?q=${encodeURIComponent(q)}`),
  captureAi: (text: string) => request<{ line: string; model: string; preview: CapturePreview; warning?: string }>("POST", "/api/capture/ai", { text }),
  rewriteNote: (text: string, style: string) => request<{ original: string; text: string; style: string; model: string; new_numbers: string[]; changes?: string[] }>("POST", "/api/assistant/rewrite", { text, style }),
  ask: (question: string) => request<AssistantAnswer>("POST", "/api/assistant/ask", { question }),
  planDay: (day?: string) => request<DayPlanProposal>("POST", "/api/assistant/plan-day", { day: day ?? null }),
  applyDayPlan: (day: string, top: string[]) => request<{ top: string[] }>("POST", "/api/assistant/plan-day/apply", { day, top }),
  trends: (weeks: number) => request<Trends>("GET", `/api/insights/trends?weeks=${weeks}`),
  draftWeekReview: (monday: string) => request<ReviewDraft>("POST", `/api/reviews/week/${monday}/draft`),
  draftSprintReview: (sprintId: string) => request<ReviewDraft>("POST", `/api/reviews/sprint/${sprintId}/draft`),
  dueReviews: () => request<DueReview[]>("GET", "/api/reviews/due"),
  reviews: () => request<Review[]>("GET", "/api/reviews"),
  review: (id: string) => request<Review>("GET", `/api/reviews/${id}`),
  openReview: (kind: ReviewKind, period: string) => request<Review>("POST", "/api/reviews", { kind, period }),
  updateReview: (id: string, changes: Based<Partial<Pick<Review, ReviewSection | "ai_model" | "ai_template">>>, keepalive = false) =>
    request<Review>("PATCH", `/api/reviews/${id}`, changes, keepalive),
  refreshReview: (id: string) => request<Review>("POST", `/api/reviews/${id}/refresh`),
  finalizeReview: (id: string, final = true) => request<Review>("POST", `/api/reviews/${id}/finalize?final=${final}`),
  draftReview: (id: string) => request<ReviewDraft>("POST", `/api/reviews/${id}/draft`),
  reviewMarkdown: async (id: string) => (await apiFetch(`/api/reviews/${id}/markdown`)).text(),
  deleteReview: (id: string) => request<void>("DELETE", `/api/reviews/${id}`),
  skills: () => request<SkillMatrix>("GET", "/api/skills"),
  createSkill: (body: { name: string; category?: string; description?: string; target_level?: number | null; level?: number | null; from_fact_id?: string | null }) =>
    request<Skill>("POST", "/api/skills", body),
  updateSkill: (id: string, changes: Based<Partial<Pick<Skill, "name" | "category" | "description" | "target_level">>>, keepalive = false) => request<Skill>("PATCH", `/api/skills/${id}`, changes, keepalive),
  deleteSkill: (id: string) => request<{ undo: string }>("DELETE", `/api/skills/${id}`),
  undoDeleteSkill: (token: string) => request<{ skipped?: string[] }>("POST", `/api/skills/undo-delete/${token}`),
  rateSkill: (id: string, level: number, note = "") => request<unknown>("POST", `/api/skills/${id}/ratings`, { level, note }),
  skillSuggestions: (id: string) => request<EvidenceSuggestion[]>("GET", `/api/skills/${id}/suggestions`),
  linkSkillEvidence: (id: string, factId: string, on = true) =>
    on ? request<{ origin: string }>("POST", `/api/skills/${id}/evidence`, { fact_id: factId }) : request<void>("DELETE", `/api/skills/${id}/evidence/${factId}`),
  skillGoal: (id: string) => request<Goal>("POST", `/api/skills/${id}/goal`),
  goals: (year: number) => request<GoalTree>("GET", `/api/goals?year=${year}`),
  goalsFlat: () => request<Goal[]>("GET", "/api/goals/flat"),
  createGoal: (body: Partial<Goal> & { title: string; horizon: GoalHorizon }) => request<Goal>("POST", "/api/goals", body),
  updateGoal: (id: string, changes: Partial<Goal>) => request<Goal>("PATCH", `/api/goals/${id}`, changes),
  deleteGoal: (id: string) => request<{ undo: string }>("DELETE", `/api/goals/${id}`),
  undoDeleteGoal: (token: string) => request<{ skipped?: string[] }>("POST", `/api/goals/undo-delete/${token}`),
  goalTasks: (id: string) => request<Task[]>("GET", `/api/goals/${id}/tasks`),
  addGoalTask: (id: string, title: string, estimate_minutes: number | null) => request<Task>("POST", `/api/goals/${id}/tasks`, { title, estimate_minutes }),
  linkGoal: (id: string, kind: "expectation" | "project", otherId: string, on = true) =>
    on ? request<void>("POST", `/api/goals/${id}/${kind}s`, { id: otherId }) : request<void>("DELETE", `/api/goals/${id}/${kind}s/${otherId}`),
  addExpectation: (body: { level: string; text: string; competency?: string | null }) => request<Expectation>("POST", "/api/career/expectations", body),
  updateExpectation: (id: string, changes: { level?: string; text?: string; competency?: string }) => request<Expectation>("PATCH", `/api/career/expectations/${id}`, changes),
  deleteExpectation: (id: string) => request<{ undo: string }>("DELETE", `/api/career/expectations/${id}`),
  undoDeleteExpectation: (token: string) => request<{ skipped?: string[] }>("POST", `/api/career/expectations/undo-delete/${token}`),
  evidenceSuggestions: (id: string) => request<EvidenceSuggestion[]>("GET", `/api/career/expectations/${id}/suggestions`),
  linkEvidence: (id: string, factId: string) => request<{ id: string; origin: string }>("POST", `/api/career/expectations/${id}/evidence`, { fact_id: factId }),
  unlinkEvidence: (id: string, factId: string) => request<void>("DELETE", `/api/career/expectations/${id}/evidence/${factId}`),
  gapTask: (id: string) => request<Task>("POST", `/api/career/expectations/${id}/gap-task`),

  /** One step on the server: the task with the day and project of its list, or nothing. The same `client_key` again makes nothing twice. */
  capture: (text: string, more: { original?: string; scheduled_date?: string; project_id?: string; client_key?: string } = {}) => request<CaptureResult>("POST", "/api/capture", { text, ...more }),
  /** Read day/time phrases with the capture grammar: one answer per text (null: not a date). */
  parseDates: (texts: string[]) => request<{ results: ({ day: string | null; start_time: string | null; deadline?: boolean } | null)[] }>("POST", "/api/dates/parse", { texts }),
  capturePreview: (text: string) => request<CapturePreview>("POST", "/api/capture/preview", { text }),
  noteLinePutAway: (ask: { key: string; text: string; note_id: string | null }) => request<PutAway>("POST", "/api/note-lines/put-away", ask, false, false),
  noteLinePlan: (ask: NoteLineIn) => request<NoteLinePlanOut>("POST", "/api/note-lines/plan", ask),
  addNoteLine: (ask: NoteLineIn) => request<AddedLineOut>("POST", "/api/note-lines", ask),
  undoNoteLine: (ask: NoteLineUndoIn) => request<NoteLineUndoneOut>("POST", "/api/note-lines/undo", ask),
  health: () => request<Health>("GET", "/api/health"),
  updateStatus: () => request<UpdateStatus>("GET", "/api/update/status"),
  /** The only call that looks for new versions on the network. */
  updateCheck: () => request<UpdateStatus>("POST", "/api/update/check", {}),
  updateRun: (source?: string) => request<UpdateJob>("POST", "/api/update/run", { confirm: true, source }),
  updateJob: () => request<UpdateJob>("GET", "/api/update/job"),
  updateProject: (id: string, changes: Based<Partial<Project>>, keepalive = false) => request<Project>("PATCH", `/api/projects/${id}`, changes, keepalive),
  deleteProject: (id: string) => request<void>("DELETE", `/api/projects/${id}`),
  projectStats: () => request<Record<string, { open: number; done: number }>>("GET", "/api/projects/stats"),
  detectTimezone: (timezone: string) => request<WorkspaceSettings>("POST", "/api/settings/detect-timezone", { timezone }),
  snippets: () => request<Snippet[]>("GET", "/api/snippets"),
  search: (q: string) => request<SearchHit[]>("GET", `/api/search${qs({ q })}`),
  searchFind: (q: string, only?: "note") => request<SearchFound>("GET", `/api/search/find${qs({ q, only })}`),
  searchWords: () => request<SearchWords>("GET", "/api/search/words"),
};

export interface PersonRow {
  id: string;
  name: string;
  role: string;
  meetings_90d: number;
  minutes_90d: number;
  last_met: string | null;
  next_meeting: string | null;
  follow_ups: number;
}

export interface PersonDetail extends Omit<PersonRow, "follow_ups"> {
  talking_points: string;
  minutes_30d: number;
  avg_rating: number | null;
  meetings: { id: string; title: string; kind: string; start_at: string; day: string; minutes: number; rating: number | null; note: string; upcoming: boolean; skipped: boolean }[];
  follow_ups: { id: string; title: string; status: string; due_date: string | null }[];
  notes: { id: string; title: string; linked: boolean; snippet: string; updated_at: string }[];
}

export interface ChecklistRow {
  id: string;
  name: string;
  lines: string[];
  uses: number;
  created_at: string;
  updated_at: string;
}

export interface HabitRow {
  id: string;
  name: string;
  emoji: string | null;
  cadence: "daily" | "weekdays" | "weekly";
  done_today: boolean;
  streak: number;
  rate_30d: number;
  last_7: boolean[];
}
