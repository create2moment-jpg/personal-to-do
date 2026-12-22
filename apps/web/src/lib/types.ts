// Mirrors apps/api/ppos_api/schemas.py. Keep in sync (OpenAPI codegen is a Phase 9 item).

export type TaskStatus = "backlog" | "planned" | "in_progress" | "blocked" | "done";

export const STATUS_LABEL: Record<TaskStatus, string> = {
  backlog: "Backlog",
  planned: "Planned",
  in_progress: "In progress",
  blocked: "Blocked / waiting",
  done: "Done",
};

export interface Task {
  id: string;
  title: string;
  description: string;
  notes: string;
  status: TaskStatus;
  priority: number;
  estimate_minutes: number | null;
  actual_minutes: number;
  project_id: string | null;
  area: string | null;
  parent_id: string | null;
  tags: string[];
  due_date: string | null;
  scheduled_date: string | null;
  recurrence: string | null;
  position: number;
  /** Where it sits among its siblings in the roadmap outline (`position` orders the Today / Week / Backlog columns). */
  outline_position: number;
  created_at: string;
  updated_at: string;
  completed_at: string | null;
  sprint_id?: string | null;
  commitment?: "committed" | "stretch" | null;
  goal_id: string | null;
  deleted_at?: string | null;
  /** "HH:MM" start on scheduled_date when timeboxed. */
  timebox_start?: string | null;
  /** The day the repeat rule itself produced for this copy (the next one counts from it). */
  repeat_anchor?: string | null;
  /** The roadmap level: initiative > epic > story > task (a plain task by default). */
  kind: TaskKind;
  /** The kind of the parent: a task under a task is a subtask, under a story or epic it is planned in its own right. */
  parent_kind?: TaskKind | null;
}

export type TaskKind = "initiative" | "epic" | "story" | "task";

/** A task that is a step of another task (a checklist item), not an item of the roadmap. */
export const isSubtask = (t: Pick<Task, "parent_id" | "parent_kind">): boolean => t.parent_id !== null && (t.parent_kind == null || t.parent_kind === "task");

/** What the work below an item adds up to (the server computes it for items that have something below). */
export interface Rollup {
  total: number;
  done: number;
  in_progress: number;
  blocked: number;
  open: number;
  estimate_minutes: number;
  done_minutes: number;
  percent: number | null;
  earliest: string | null;
  latest: string | null;
  overdue: number;
  children: number;
  descendants: number;
}

/** One level of an item's trail (initiative / epic / story above it). */
export interface Crumb {
  id: string;
  title: string;
  kind: TaskKind;
}

export type NoteKind =
  | "general"
  | "journal"
  | "meeting"
  | "technical"
  | "project"
  | "idea"
  | "learning"
  | "career_evidence"
  | "template";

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

export interface NoteSummary {
  id: string;
  title: string;
  kind: NoteKind;
  note_date: string | null;
  tags: string[];
  version: number;
  updated_at: string;
  /** Encrypted with the lock password. */
  locked?: boolean;
  /** Kept at the top of the notes list. */
  starred?: boolean;
}

export interface Note extends NoteSummary {
  body: string;
  /** Locked and not unlocked right now: the body was not sent. */
  sealed?: boolean;
  /** After a rename: how many other notes had their [[links]] updated. */
  links_updated?: number;
  /** ... and how many locked notes may still link to the old title (they cannot be updated while sealed). */
  links_locked?: number;
  /** Revision of the stored note: send it back as `base_rev` when saving. */
  rev: number;
  /** `#tags` written in the text (the ones added by hand are in `tags`). */
  inline_tags?: string[] | null;
  project_id: string | null;
  created_at: string;
}

export interface NoteVersion {
  note_id: string;
  version: number;
  title: string;
  body: string;
  created_at: string;
  /** Why it was kept: autosave, saved, before improve, before restore… (empty on older versions). */
  reason?: string;
}

export interface Project {
  id: string;
  name: string;
  description: string;
  area: string | null;
  status: "active" | "paused" | "archived";
  color: string | null;
  created_at: string;
  updated_at: string;
  emoji?: string | null;
}

export interface DailyReview {
  unfinished: string;
  blockers: string;
  learning: string;
  wins: string;
  tomorrow_first_task: string;
  completed_at: string | null;
}

export interface DailyPlan {
  day: string;
  capacity_minutes: number;
  objective: string;
  top_priority_ids: string[];
  review: DailyReview;
  capacity_mode?: "auto" | "manual";
}

export interface Capacity {
  capacity_minutes: number;
  planned_minutes: number;
  unestimated_count: number;
  done_minutes: number;
  remaining_capacity: number;
  load_ratio: number;
  overcommitted: boolean;
}

export interface Today {
  day: string;
  plan: DailyPlan;
  tasks: Task[];
  overdue: Task[];
  due_today_unscheduled: Task[];
  /** Due this day (or already past due) but planned for another day. */
  due_elsewhere?: Task[];
  capacity: Capacity;
  journal: Note | null;
  time: DayTime | null;
  meetings: Meeting[];
}

export interface SearchHit {
  entity_type: "task" | "note" | "project" | "day" | "page" | "chunk" | "board";
  entity_id: string;
  title: string;
  snippet: string;
}

export interface CaptureResult {
  kind: string;
  task: Task | null;
  note: Note | null;
  warnings: string[];
  meeting?: Meeting | null;
  series?: { series_key: string; title: string; cadence: string } | null;
}

export interface CapturePreview {
  kind: "task" | "idea" | "note" | "call" | "meeting";
  repeat?: string | null;
  people?: string[];
  start_time?: string | null;
  title: string;
  tags: string[];
  priority: number;
  estimate_minutes: number | null;
  scheduled_date: string | null;
  due_date: string | null;
  project_hint: string | null;
  project_name: string | null;
  /** @tokens the parser did not understand (they stay in the title). */
  unparsed?: string[];
  /** Understood but worth a look (planned after its deadline). */
  warnings?: string[];
}

export interface Health {
  status: string;
  version: string;
  schema_version: number;
  data_dir: string;
  demo: boolean;
  ai: { enabled: boolean; note: string };
  /** Bumped by every in-app restore; a tab that sees it change must reload. */
  restore_epoch?: number;
  /** Set when an interrupted restore was finished or undone at start-up. */
  restore_notice?: string | null;
  /** The last automatic backup failed. */
  backup_problem?: string | null;
  /** The encrypted copy in a second place is overdue. */
  copy_reminder?: string | null;
}

// ------------------------------------------------------------------ Phase 2/3

export interface WorkspaceSettings {
  timezone: string;
  work_start: string;
  work_end: string;
  workdays: number[];
  buffer_percent: number;
  sprint_length_days: number;
  default_task_minutes: number;
  /** The estimate a new task made in the app starts with (0 = none). */
  default_estimate_minutes: number;
  /** The step of the card's − / + buttons. */
  estimate_step_minutes: number;
  work_minutes: number;
  /** false until someone chose a time zone or the browser's was adopted on first run. */
  timezone_confirmed?: boolean;
}

export type SprintStatus = "planned" | "active" | "completed";

export interface Sprint {
  id: string;
  name: string;
  goal: string;
  start_date: string;
  end_date: string;
  status: SprintStatus;
  review_summary: string;
  review_lessons: string;
  completed_at: string | null;
}

export interface BurndownPoint {
  day: string;
  remaining_minutes: number; // -1 = future
  ideal_minutes: number;
  scope_minutes: number;
}

export interface SprintSummary {
  sprint: Sprint;
  tasks: Task[];
  committed_total: number;
  committed_done: number;
  stretch_total: number;
  stretch_done: number;
  committed_minutes: number;
  remaining_minutes: number;
  added_after_start: string[];
  removed_after_start: string[];
  burndown: BurndownPoint[];
  days_total: number;
  days_elapsed: number;
  completion_rate: number;
}

export type Attendance = "attended" | "skipped" | "partial";

export interface Meeting {
  id: string;
  source: "ics" | "manual";
  kind: "meeting" | "call";
  title: string;
  start_at: string;
  end_at: string;
  all_day: boolean;
  location: string | null;
  organizer: string | null;
  series_key: string | null;
  status: Attendance | null;
  effective_status: Attendance;
  /** Not started yet and no attendance set by you: shown without an attendance choice. */
  upcoming?: boolean;
  counted_minutes: number;
  duration_minutes: number;
  attended_minutes: number | null;
  rating: number | null;
  note: string;
  topic: string | null;
  people: string[];
  series_default_status: "attending" | "skipped" | null;
  cadence: string | null;
  /** The calendar file cancelled it; kept (with your notes) and shown as cancelled. */
  source_cancelled?: boolean;
}

export interface MeetingSeries {
  series_key: string;
  title: string;
  cadence: string | null;
  default_status: "attending" | "skipped";
  rating: number | null;
  notes: string;
  topic: string | null;
  occurrences_4w: number;
  avg_minutes: number;
  minutes_per_month: number;
  next_start: string | null;
  last_start: string | null;
  source: "ics" | "app";
  plan: SeriesPlan | null;
  /** People linked to every occurrence (a recurring 1:1 with Priya). */
  people?: string[];
}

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

export interface DayTime {
  day: string;
  work_minutes: number;
  meeting_minutes: number;
  meeting_minutes_total: number;
  available_minutes: number;
  capacity_minutes: number;
}

export interface WeekDay {
  day: string;
  tasks: Task[];
  time: DayTime;
  capacity_minutes: number;
  planned_minutes: number;
  meetings: Meeting[];
  /** Open tasks due this day that are planned for another day (or not planned). */
  due?: Task[];
}

export interface WeeklyObjective {
  text: string;
  done: boolean;
  emoji?: string | null;
}

export interface WeeklyPlan {
  week_start: string;
  objectives: WeeklyObjective[];
  notes: string;
  review_wins: string;
  review_lessons: string;
  review_risks: string;
  review_next_focus: string;
  review_completed_at: string | null;
}

export interface Week {
  week_start: string;
  plan: WeeklyPlan;
  days: WeekDay[];
  sprint: Sprint | null;
  sprint_backlog: Task[];
}

export interface WeekReview {
  week_start: string;
  planned: number;
  done: number;
  open: number;
  done_titles: string[];
  open_titles: string[];
  estimate_minutes: number;
  actual_minutes: number;
  meeting_minutes: number;
  available_minutes: number;
  work_minutes: number;
  objectives: WeeklyObjective[];
  /** Due this week, not done, and past due. */
  missed_deadlines?: Task[];
}

export interface Ranked {
  name: string;
  minutes: number;
  count: number;
}

export interface TimeInsights {
  start: string;
  end: string;
  days: DayTime[];
  meeting_minutes: number;
  work_minutes: number;
  available_minutes: number;
  meetings_count: number;
  calls_count: number;
  by_person: Ranked[];
  by_topic: Ranked[];
  by_series: { series_key: string; title: string; minutes: number; count: number; rating: number | null }[];
  rated_minutes: number;
  avg_rating: number | null;
  reconsider: { series_key: string; title: string; minutes: number; rating: number | null; suggestion: string }[];
}

export interface Named {
  id: string;
  name: string;
}

export interface IcsImportResult {
  events: number;
  created: number;
  updated: number;
  cancelled: number;
  series: number;
  /** Future, untouched meetings the file no longer lists — removed only after you confirm. */
  removable: { id: string; title: string; start_at: string; keeps_notes?: boolean }[];
  /** Meetings with your notes that were marked cancelled instead of removed. */
  marked_cancelled?: number;
}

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
export type NodeKind = "chapter" | "section" | "page";

export interface Book {
  id: string;
  title: string;
  emoji: string | null;
  description: string;
}

export interface BookNode {
  id: string;
  book_id: string;
  parent_id: string | null;
  kind: NodeKind;
  title: string;
  emoji: string | null;
  position: number;
  updated_at: string;
  use_count: number;
  variables: string[];
}

export interface Page extends BookNode {
  body: string;
  tags: string[];
  version: number;
  last_used_at: string | null;
  rating: number | null;
  created_at: string;
  /** Send back as `base_rev` when saving: a save based on an older one is refused (409). */
  rev: number;
}

export interface PromptVersion {
  version: number;
  body: string;
  source: "original" | "edited" | "ai" | "used" | "restored";
  model: string | null;
  prompt_template: string | null;
  note: string;
  created_at: string;
}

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
export type DocStatus = "queued" | "processing" | "ready" | "needs_ocr" | "failed";

export interface DocumentInfo {
  id: string;
  title: string;
  filename: string;
  mime: string;
  sha256: string;
  size_bytes: number;
  kind: string;
  status: DocStatus;
  error: string | null;
  pages: number | null;
  chars: number | null;
  extractor_version: string | null;
  created_at: string;
  processed_at: string | null;
}

export interface DocChunk {
  id: string;
  seq: number;
  page_start: number | null;
  page_end: number | null;
  section: string | null;
  text: string;
}

export interface DocumentDetail extends DocumentInfo {
  chunks: DocChunk[];
}

export interface DocHit {
  document_id: string;
  document_title: string;
  chunk_id: string;
  page_start: number | null;
  page_end: number | null;
  section: string | null;
  snippet: string;
}

export type FactStatus = "proposed" | "accepted" | "rejected";

export interface Fact {
  id: string;
  document_id: string;
  chunk_id: string | null;
  page: number | null;
  section: string | null;
  kind: string;
  statement: string;
  quote: string;
  confidence: number;
  epistemic: string;
  status: FactStatus;
  model: string;
  prompt_template: string;
  note: string;
}

export interface FactRun {
  id: string;
  status: "queued" | "running" | "done" | "failed";
  model: string | null;
  prompt_template: string | null;
  chunks_total: number;
  chunks_done: number;
  facts_found: number;
  facts_dropped: number;
  error: string | null;
  started_at: string;
  finished_at: string | null;
}

export interface Expectation {
  id: string;
  level: string;
  text: string;
  competency: string | null;
  source_fact_id: string | null;
  position: number;
  created_at: string;
  updated_at: string;
}

export interface Evidence {
  fact: Fact;
  document_title: string;
  origin: "user" | "suggestion";
  score: number | null;
  note: string;
}

export interface CareerRow {
  expectation: Expectation;
  evidence: Evidence[];
  suggestion_count: number;
  goals: { id: string; title: string; period: string; progress: number | null; status: string }[];
}

export interface CareerLevel {
  level: string;
  total: number;
  covered: number;
  rows: CareerRow[];
}

export interface CareerMatrix {
  levels: CareerLevel[];
  evidence_pool: number;
  disclaimer: string;
}

export interface EvidenceSuggestion {
  fact: Fact;
  document_title: string;
  score: number;
  shared: string[];
  /** Cosine similarity when the local embedding model judged it similar in meaning. */
  similarity?: number | null;
}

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
export type GoalHorizon = "year" | "quarter" | "month";
export type GoalStatus = "active" | "achieved" | "paused" | "dropped";
export type GoalMode = "auto" | "manual" | "metric";
export type GoalPace = "ahead" | "on track" | "behind" | "not started" | "upcoming" | "ended" | GoalStatus;

export interface Goal {
  id: string;
  title: string;
  description: string;
  horizon: GoalHorizon;
  period: string;
  parent_id: string | null;
  status: GoalStatus;
  progress_mode: GoalMode;
  manual_progress: number | null;
  metric_unit: string | null;
  metric_start: number | null;
  metric_target: number | null;
  metric_current: number | null;
  emoji: string | null;
  position: number;
  created_at: string;
  updated_at: string;
  achieved_at: string | null;
}

export interface GoalNode {
  goal: Goal;
  progress: { value: number | null; basis: string; done: number; total: number };
  pace: GoalPace;
  period_start: string;
  period_end: string;
  expectation_ids: string[];
  project_ids: string[];
  skill_ids: string[];
  children: GoalNode[];
}

export interface GoalTree {
  year: number;
  roots: GoalNode[];
}

// ------------------------------------------------------------------ Skills
export interface Skill {
  id: string;
  name: string;
  category: string;
  description: string;
  target_level: number | null;
  position: number;
  created_at: string;
  updated_at: string;
}

export interface SkillRow {
  skill: Skill;
  level: number | null;
  previous: number | null;
  rated_at: string | null;
  gap: number | null;
  history: { id: string; level: number; note: string; rated_at: string }[];
  evidence: { fact: Fact; document_title: string; origin: string }[];
  suggestion_count: number;
  goal_ids: string[];
}

export interface SkillMatrix {
  categories: { category: string; rows: SkillRow[] }[];
  levels: Record<string, [string, string]>;
  candidates: Fact[];
}

// ------------------------------------------------------------------ Reviews
export type ReviewKind = "month" | "bimonth" | "quarter" | "year";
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

export interface Review {
  id: string;
  kind: ReviewKind;
  period: string;
  label: string;
  status: "draft" | "final";
  highlights: string;
  challenges: string;
  learnings: string;
  next_focus: string;
  snapshot: ReviewSnapshot;
  ai_model: string | null;
  ai_template: string | null;
  created_at: string;
  updated_at: string;
  finalized_at: string | null;
}

export interface DueReview {
  kind: ReviewKind;
  period: string;
  label: string;
  review_id: string | null;
  status: "draft" | "final" | null;
  in_progress: boolean;
}

export interface ReviewDraft {
  sections: Partial<Record<ReviewSection, string[]>>;
  dropped: [string, string][];
  model: string;
  template: string;
  /** What each [S1]-style code in the bullets stands for (only the ones cited). */
  sources?: Record<string, string>;
  /** Kept bullets whose numbers were not found in the cited items (bullet → reason). */
  flags?: Record<string, string>;
  /** Bullets with a derived number: the arithmetic behind it, to check (bullet → "125% − 100% = 25%"). */
  derived?: Record<string, string>;
}

// ------------------------------------------------------------------ Insights
export interface WeekStat {
  week_start: string;
  tasks_done: number;
  done_estimate: number;
  actual_minutes: number;
  accuracy: number | null;
  planned: number;
  planned_done: number;
  reliability: number | null;
  meeting_minutes: number;
  work_minutes: number;
  available_minutes: number;
}

export interface Trends {
  weeks: WeekStat[];
  by_project: [string, number, number][];
  by_topic: [string, number, number][];
  by_person: [string, number, number][];
}

// ------------------------------------------------------------------ Assistant
export interface AssistantSource {
  kind: "note" | "page" | "chunk" | "task" | "meeting" | "person" | "goal" | "review" | "skill" | "evidence";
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

export interface TimeSpan {
  start: string;
  end: string;
  minutes: number;
}

export interface DayTimeline {
  day: string;
  window: TimeSpan | null;
  meetings: (TimeSpan & { id: string; title: string; kind: string; attending: boolean })[];
  boxes: (TimeSpan & { task: Task })[];
  free: TimeSpan[];
  unboxed: Task[];
  free_minutes: number;
  default_minutes: number;
}

export interface TimeboxProposal {
  day: string;
  placements: (TimeSpan & { task: Task })[];
  unplaced: Task[];
}

export interface WorkflowAction {
  id: string;
  kind: string;
  label: string;
  detail: string;
  selected: boolean;
  outcome: string | null;
  params: Record<string, unknown>;
}

export interface WorkflowRun {
  id: string;
  workflow: string;
  created_at: string;
  title: string;
  summary: string;
  actions: WorkflowAction[];
  notes: string[];
  status: "proposed" | "applied" | "dismissed";
  applied_at: string | null;
}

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
