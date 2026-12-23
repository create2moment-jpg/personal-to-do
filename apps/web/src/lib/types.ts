// The names the app uses for the API's types. api.gen.ts is made from the server's schema
// (`python scripts/web_types.py`; a test fails when it is out of date), so a field that is renamed or removed there
// is a compile error here. What is still written by hand below belongs to calls whose answer has no model yet.
import type * as Api from "./api.gen";

/** A server type with some fields known more exactly than the schema says. The fields must exist there. */
type Narrow<Server, Exact extends { [K in keyof Exact]: K extends keyof Server ? unknown : never }> = Omit<Server, keyof Exact> & Exact;

export type TaskStatus = Api.TaskStatus;

export const STATUS_LABEL: Record<TaskStatus, string> = {
  backlog: "Backlog",
  planned: "Planned",
  in_progress: "In progress",
  blocked: "Blocked / waiting",
  done: "Done",
};

/**
 * - `outline_position`: Where it sits among its siblings in the roadmap outline (`position` orders the Today / Week / Backlog columns).
 * - `timebox_start`: "HH:MM" start on scheduled_date when timeboxed.
 * - `repeat_anchor`: The day the repeat rule itself produced for this copy (the next one counts from it).
 * - `kind`: The roadmap level: initiative > epic > story > task (a plain task by default).
 * - `parent_kind`: The kind of the parent: a task under a task is a subtask, under a story or epic it is planned in its own right.
 */
export type Task = Api.TaskOut;

export type TaskKind = Api.TaskKind;

/** A task that is a step of another task (a checklist item), not an item of the roadmap. */
export const isSubtask = (t: Pick<Task, "parent_id" | "parent_kind">): boolean => t.parent_id !== null && (t.parent_kind == null || t.parent_kind === "task");

/** What the work below an item adds up to (the server computes it for items that have something below). */
export type Rollup = Api.RollupOut;

/** One level of an item's trail (initiative / epic / story above it). */
export type Crumb = Api.CrumbOut;

export type NoteKind = Api.NoteKind;

export const NOTE_KINDS: NoteKind[] = [
  "general",
  "journal",
  "meeting",
  "technical",
  "project",
  "idea",
  "learning",
  "career_evidence",
  "template",
];

/**
 * - `locked`: Encrypted with the lock password.
 * - `starred`: Kept at the top of the notes list.
 * - `home`: Where the note lives; `project_id` / `area_id` say which one. Changed by moving (`lib/noteHomes.ts`).
 * - `preview`: Lists only: the first words as plain text (empty for a locked note).
 */
export type NoteSummary = Api.NoteSummaryOut;

/**
 * - `sealed`: Locked and not unlocked right now: the body was not sent.
 * - `links_updated`: After a rename: how many other notes had their [[links]] updated.
 * - `links_locked`: ... and how many locked notes may still link to the old title (they cannot be updated while sealed).
 * - `rev`: Revision of the stored note: send it back as `base_rev` when saving.
 * - `inline_tags`: `#tags` written in the text (the ones added by hand are in `tags`).
 */
export type Note = Api.NoteOut;

/**
 * - `reason`: Why it was kept: autosave, saved, before improve, before restore… (empty on older versions).
 */
export type NoteVersion = Api.NoteVersionOut;

export type Project = Api.ProjectOut;

export type DailyReview = Api.DailyReviewOut;

export type DailyPlan = Api.DailyPlanOut;

export type Capacity = Api.CapacityOut;

/**
 * - `due_elsewhere`: Due this day (or already past due) but planned for another day.
 */
export type Today = Api.TodayOut;

export type SearchHit = Api.SearchHitOut;
export type SearchFound = Api.SearchFoundOut;
export type SearchWords = Api.SearchWordsOut;
export type Snippet = Api.SnippetOut;

export type CaptureResult = Narrow<Api.CaptureOut, { series: { series_key: string; title: string; cadence: string } | null }>;

/**
 * - `unparsed`: @tokens the parser did not understand (they stay in the title).
 * - `warnings`: Understood but worth a look (planned after its deadline).
 */
export type CapturePreview = Api.CapturePreviewOut;

/**
 * - `restore_epoch`: Bumped by every in-app restore; a tab that sees it change must reload.
 * - `restore_notice`: Set when an interrupted restore was finished or undone at start-up.
 * - `backup_problem`: The last automatic backup failed.
 * - `copy_reminder`: The encrypted copy in a second place is overdue.
 * - `disk_full`: Nothing can be saved now; `disk_low`: little space is left; `disk_help`: what helps.
 */
export type UpdateStatus = Api.UpdateStatusOut;
export type UpdateJob = Api.UpdateJobOut;
export type Health = Narrow<Api.HealthOut, { ai: { enabled: boolean; note: string } }>;

// ------------------------------------------------------------------ Phase 2/3

/**
 * - `default_estimate_minutes`: The estimate a new task made in the app starts with (0 = none).
 * - `estimate_step_minutes`: The step of the card's − / + buttons.
 * - `timezone_confirmed`: false until someone chose a time zone or the browser's was adopted on first run.
 */
export type WorkspaceSettings = Omit<Api.WorkspaceSettingsOut, "timezone_confirmed" | "layouts" | "layouts_rev"> &
  Partial<Pick<Api.WorkspaceSettingsOut, "timezone_confirmed" | "layouts" | "layouts_rev">>;

export type SprintStatus = Api.SprintStatus;

export type Sprint = Api.SprintOut;

/**
 * - `remaining_minutes`: -1 = future
 */
export type BurndownPoint = Api.BurndownPointOut;

export type SprintSummary = Api.SprintSummaryOut;

export type Attendance = Api.Attendance;

/**
 * - `upcoming`: Not started yet and no attendance set by you: shown without an attendance choice.
 * - `source_cancelled`: The calendar file cancelled it; kept (with your notes) and shown as cancelled.
 */
export type Meeting = Api.MeetingOut;

/**
 * - `people`: People linked to every occurrence (a recurring 1:1 with Priya).
 */
export type MeetingSeries = Narrow<Api.SeriesOut, { plan: SeriesPlan | null }>;

export interface RecurrenceRule {
  freq: "daily" | "weekly" | "monthly";
  interval: number;
  weekdays: number[]; // 0 = Monday
  until: string | null;
  count: number | null;
}

export interface SeriesPlan {
  recurrence: RecurrenceRule;
  first_day: string;
  start_time: string;
  minutes: number;
  kind: "meeting" | "call";
  people: string[];
  topic: string | null;
  location: string | null;
}

export type DayTime = Api.DayTimeOut;

/**
 * - `due`: Open tasks due this day that are planned for another day (or not planned).
 */
export type WeekDay = Api.WeekDayOut;

export type WeeklyObjective = Api.WeeklyObjectiveOut;

export type WeeklyPlan = Api.WeeklyPlanOut;

export type Week = Api.WeekOut;

/**
 * - `missed_deadlines`: Due this week, not done, and past due.
 */
export type WeekReview = Api.WeekReviewOut;

export type Ranked = Api.RankedOut;

export type TimeInsights = Narrow<Api.InsightsOut, { reconsider: { series_key: string; title: string; minutes: number; rating: number | null; suggestion: string }[] }>;

export type Named = Api.NamedOut;

/**
 * - `removable`: Future, untouched meetings the file no longer lists — removed only after you confirm.
 * - `marked_cancelled`: Meetings with your notes that were marked cancelled instead of removed.
 */
export type IcsImportResult = Api.IcsImportOut;

export interface BackupFileInfo {
  name: string;
  created_at: string;
  size: number;
  encrypted: boolean;
  automatic: boolean;
  /** Made before a restore or put-back: the way back. */
  safety?: boolean;
  /** What the row is: made by hand, daily, or before a restore / put back. */
  kind?: "manual" | "automatic" | "before-restore" | "before-put-back";
}

export interface BackupStatus {
  folder: string;
  last: BackupFileInfo | null;
  count: number;
  backups: BackupFileInfo[];
  auto: { enabled: boolean; keep: number };
  auto_count: number;
  safety_count?: number;
  safety_bytes?: number;
  /** Safety backups together are big (they are never deleted by themselves). */
  safety_big?: boolean;
  /** Old safety backups the person may choose to delete (never done automatically). */
  safety_old?: BackupFileInfo[];
  safety_keep_days?: number;
  safety_keep_newest?: number;
  /** The newest safety backup (the data a restore replaced). */
  last_safety?: BackupFileInfo | null;
  /** Entries in the data folder that are not this app's: left out of backups. */
  foreign_entries?: string[];
  /** The last automatic backup failed (full disk, permissions): said in plain words. */
  auto_error?: { message: string; at: string } | null;
  restore_command: string;
  /** Plaintext copies of replaced data kept because the safety backup could not be verified. */
  previous_copies?: { name: string; path: string; size: number }[];
  /** A restore a crash interrupted was finished or undone at start-up; says which. */
  restore_notice?: { outcome: string; message: string; kept: string | null } | null;
}

/** Automatic encrypted copies in a second place (off until set up). */
export interface CopyStatus {
  configured: boolean;
  enabled: boolean;
  /** Its settings cannot be read: it has to be set up again. */
  damaged: boolean;
  folder: string;
  /** How many copies to keep; null keeps every one. */
  keep: number | null;
  remind_days: number;
  running: boolean;
  /** The last copy that was read back and compared. */
  last: { at: string; name: string; size: number } | null;
  copies: number;
  used: number;
  free: number | null;
  same_disk: boolean;
  problem: string | null;
  warning: string | null;
  /** The sync program whose folder it seems to be ("OneDrive"), or null. */
  service: string | null;
  /** Not only by its name. */
  service_sure: boolean;
  /** The smallest limit in this folder, and why a smaller one that is set counts as more. */
  keep_min: number;
  keep_note: string | null;
  reminder: string | null;
}

export interface RestoreResult {
  restored_from: string | null;
  safety_backup: string;
  previous_data: string | null;
  note?: string;
  skipped?: string[];
  restore_epoch?: number;
}

// ------------------------------------------------------------------ Prompt Book
export type NodeKind = Api.NodeKind;

export type Book = Api.BookOut;

export type BookNode = Api.BookNodeOut;

/**
 * - `rev`: Send back as `base_rev` when saving: a save based on an older one is refused (409).
 */
export type Page = Api.PageOut;

export type PromptVersion = Api.VersionOut;

export interface Improvement {
  original: string;
  improved: string;
  style: string;
  model: string;
  template: string;
  latency_ms: number;
  version: number;
}

export type ImproveEvent = { type: "delta"; text: string } | ({ type: "done" } & Improvement) | { type: "error"; message: string };

export interface AiStatus {
  enabled: boolean;
  provider: string;
  model: string;
  reachable: boolean;
  local_only: boolean;
}

// ------------------------------------------------------------------ Knowledge
export type DocStatus = Api.DocStatus;

export type DocumentInfo = Api.DocumentOut;

export type DocChunk = Api.ChunkOut;

export type DocumentDetail = Api.DocumentDetail;

export type DocHit = Api.HitOut;

export type FactStatus = Fact["status"];

export type Fact = Api.FactOut;

export type FactRun = Api.FactRunOut;

export type Expectation = Api.ExpectationOut;

export type Evidence = Api.CareerEvidenceOut;

export type CareerRow = Api.CareerRowOut;

export type CareerLevel = Api.LevelOut;

export type CareerMatrix = Api.CareerMatrixOut;

/**
 * - `similarity`: Cosine similarity when the local embedding model judged it similar in meaning.
 */
export type EvidenceSuggestion = Api.SuggestionOut;

export type LlmPreset = "llamacpp" | "vllm" | "ollama" | "lmstudio" | "custom";

export interface LlmConfig {
  enabled: boolean;
  preset: LlmPreset;
  base_url: string;
  model: string;
  api_key_env: string;
  reasoning_effort: "" | "low" | "medium" | "high";
  temperature: number;
  max_tokens: number;
  context_limit: number;
  timeout_seconds: number;
  embedding_model: string;
}

export interface AiConfigState {
  config: LlmConfig;
  source: "app" | "env";
  key_source: "session" | "env" | "none";
  presets: Record<LlmPreset, string>;
  local_only: boolean;
  active: { provider: string; model: string };
  /** Only on Apply: whether the model server answered right after saving. */
  reachable?: boolean;
}

export interface AiTestReport {
  ok: boolean;
  model: string;
  latency_ms: number;
  reply: string;
  error: string;
  models: string[];
  checks: { name: string; ok: boolean; ms: number; detail: string }[];
}

// ------------------------------------------------------------------ Goals
export type GoalHorizon = Goal["horizon"];
export type GoalStatus = Goal["status"];
export type GoalMode = Goal["progress_mode"];
export type GoalPace = GoalNode["pace"];

export type Goal = Api.GoalOut;

export type GoalNode = Api.GoalsNodeOut;

export type GoalTree = Api.GoalsTreeOut;

// ------------------------------------------------------------------ Skills
export type Skill = Api.SkillOut;

export type SkillRow = Api.SkillsRowOut;

export type SkillMatrix = Api.SkillsMatrixOut;

// ------------------------------------------------------------------ Reviews
export type ReviewKind = Review["kind"];
export type ReviewSection = "highlights" | "challenges" | "learnings" | "next_focus";

export interface ReviewSnapshot {
  start: string;
  end: string;
  computed_at: string;
  complete: boolean;
  tasks: { completed: number; estimated_minutes: number; actual_minutes: number; accuracy: number | null; both_count?: number; both_estimated_minutes?: number; both_actual_minutes?: number; on_time: number; with_due: number; by_project: [string, number, number][]; top: string[] };
  time: { meeting_minutes?: number; work_minutes?: number; meeting_share?: number; meetings?: number; calls?: number; by_person?: [string, number, number][]; by_topic?: [string, number, number][]; avg_rating?: number | null };
  sprints: { name: string; goal: string; committed: number; done: number; status: string }[];
  goals: { title: string; horizon: string; period: string; status: string; progress: number | null; pace: string; basis: string; achieved_in_period: boolean }[];
  skills: { name: string; from: number | null; to: number }[];
  evidence: { kind: string; statement: string; document: string }[];
  notes: { wins: [string, string][]; learnings: [string, string][]; blockers: [string, string][] };
  items: { id: string; text: string }[];
}

export type Review = Narrow<Api.ReviewOut, { snapshot: ReviewSnapshot }>;

export type DueReview = Api.DueOut;

/**
 * - `sources`: What each [S1]-style code in the bullets stands for (only the ones cited).
 * - `flags`: Kept bullets whose numbers were not found in the cited items (bullet → reason).
 * - `derived`: Bullets with a derived number: the arithmetic behind it, to check (bullet → "125% − 100% = 25%").
 */
export type ReviewDraft = Api.DraftOut;

// ------------------------------------------------------------------ Insights
export type WeekStat = Api.WeekStatOut;

export type Trends = Api.TrendsOut;

// ------------------------------------------------------------------ Assistant
export interface AssistantSource {
  kind: "note" | "page" | "chunk" | "board" | "task" | "meeting" | "person" | "goal" | "review" | "skill" | "evidence" | "day";
  id: string;
  title: string;
  text: string;
  link: string;
  n: number;
  via: string[];
}

export interface AssistantAnswer {
  question: string;
  text: string;
  sources: AssistantSource[];
  cited: number[];
  invalid: number[];
  model: string;
  semantic: boolean;
  /** The answer sentence by sentence. Only structural problems are flagged; "cited" never means verified. */
  sentences: { text: string; cites: number[]; status: "cited" | "uncited" | "invalid_citation" | "number_missing" | "note"; reason?: string; evidence?: [number, string][]; derived?: string[]; shared?: boolean }[];
  factual: number;
  cited_sentences: number;
  uncited: number;
  invalid_citations: number;
  number_missing: number;
  /** Highlighted sentences: uncited + invalid citation + number not found. */
  attention: number;
  /** Plain sentences covered only by the citation ending their paragraph (not counted as cited). */
  shared?: number;
}

export interface AssistantStatus {
  model: string;
  indexed: number;
  total: number;
  running: boolean;
  error: string | null;
  ai: boolean;
}

export interface DayPlanProposal {
  day: string;
  top: { id: string; title: string; why: string }[];
  note: string;
  dropped: string[];
  model: string;
  capacity_minutes: number;
  meeting_minutes: number;
  current_top: { id: string; title: string }[];
}

export type TimeSpan = Api.SpanOut;

export type DayTimeline = Api.TimelineOut;

export type TimeboxProposal = Api.ProposalOut;

export type WorkflowAction = Api.ActionOut;

export type WorkflowRun = Api.RunOut;

export interface NoteConnections {
  outgoing: { title: string; note_id: string | null; heading: string | null; alias: string | null }[];
  backlinks: { note_id: string; title: string; snippets: string[] }[];
  unlinked: { note_id: string; title: string; count: number; snippets: string[] }[];
  outline: { level: number; text: string }[];
}

export interface NoteGraphData {
  nodes: { id: string; title: string; kind: string; ghost: boolean; degree: number }[];
  edges: { source: string; target: string }[];
}
export type TaskRef = Api.TaskRefOut;
export type NoteLine = Api.NoteLineOut;
export type OpenPoints = Api.OpenPointsOut;
export type NotePoints = Api.NotePointsOut;
export type Marks = Api.MarksOut;
export type OpenPoint = Api.OpenPointOut;
export type PointRef = Api.PointRef;
export type PointTask = Api.PointTask;
export type MeetingPage = Api.MeetingPageOut;

export type Minutes = Api.MinutesOut;

export type MinutesSummary = Api.MinutesSummaryOut;

/** What sync programs keep in step on this computer: places for copies, and a warning when the data lies in one. */
export type SyncedFolders = Api.SyncedFoldersOut;
