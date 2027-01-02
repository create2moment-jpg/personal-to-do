// Made by scripts/web_types.py from the API's schema. Do not edit: change the models
// in apps/api and run `python scripts/web_types.py` again. The app uses them through lib/types.ts.

export interface ActionOut {
  id: string;
  kind: string;
  label: string;
  detail: string;
  selected: boolean;
  outcome: string | null;
  params: Record<string, unknown>;
}

export interface ActivityOut {
  weeks: ActivityWeekOut[];
  boards_from: string | null;
}

export interface ActivityWeekOut {
  week: string;
  tasks: DoneTaskOut[];
  files: WorkedOnOut[];
  meetings: HeldMeetingOut[];
  logged: LoggedTimeOut[];
}

export interface AddedLineOut {
  note: NoteOut;
  before: string | null;
  line: string;
  title: string;
  heading: string | null;
  at: number;
  above: string;
  count: number;
  made_note: boolean;
  made_heading: string | null;
  repeated: boolean;
}

export interface AddressIn {
  address: string;
}

export interface AgreementOut {
  text: string;
  state: "done" | "open" | "task done" | "task open";
}

export interface AiActiveOut {
  provider: string;
  model: string;
}

export interface AiApplyIn {
  enabled: boolean;
  preset: string;
  base_url: string;
  model?: string;
  api_key_env?: string;
  reasoning_effort?: string;
  temperature: number;
  max_tokens: number;
  context_limit: number;
  timeout_seconds: number;
  embedding_model?: string;
  api_key?: string | null;
  clear_key?: boolean;
}

export interface AiCheckOut {
  name: string;
  ok: boolean;
  ms: number;
  detail: string;
}

export interface AiStateOut {
  config: LLMConfig;
  source: "app" | "env";
  key_source: "session" | "env" | "none";
  presets: Record<string, string>;
  local_only: boolean;
  active: AiActiveOut;
  reachable?: boolean;
}

export interface AiStatusOut {
  enabled: boolean;
  provider: string;
  model: string;
  reachable: boolean;
  local_only: boolean;
}

export interface AiTestOut {
  ok: boolean;
  model: string;
  latency_ms: number;
  reply: string;
  error: string;
  models: string[];
  checks: AiCheckOut[];
}

export interface AppliedItem {
  id: string;
  stamp: string;
}

export interface AppliedOut {
  done: string[];
  failed: StepLeft[];
  undo: string;
}

export interface ApplyIdeasIn {
  key: string;
  ideas: string[];
}

export interface ApplyItem {
  task_id: string;
  start?: string | null;
}

export interface ApplySummaryIn {
  key: string;
  title: string;
  points: PointIn[];
  project_id?: string | null;
  tags?: string[];
  link_board?: boolean;
}

export interface ApplyThemesIn {
  key: string;
  themes: ThemeIn[];
}

export interface ArchiveQuery {
  q?: string;
  limit?: number;
  after_at?: string | null;
  after_id?: string;
}

export interface ArchivedPadOut {
  id: string;
  title: string;
  preview: string;
  size: number;
  created_at: string;
  updated_at: string;
  archived_at: string | null;
  rev: number;
}

export interface AreaCountOut {
  id: string;
  name: string;
  parent_id: string | null;
  position: number;
  created_at: string;
  updated_at: string;
  count: number;
}

export interface AreaCreate {
  name: string;
  parent_id?: string | null;
}

export interface AreaDelete {
  to?: PlaceIn | null;
}

export interface AreaDeleted {
  moved: number;
  before: PlacedNote[];
  missing: string[];
  inbox: string[];
  areas: AreaOut[];
}

export interface AreaMerge {
  into: string;
}

export interface AreaMove {
  parent_id?: string | null;
  before?: string | null;
  same_name?: "refuse" | "merge" | "keep";
}

export interface AreaOut {
  id: string;
  name: string;
  parent_id: string | null;
  position: number;
  created_at: string;
  updated_at: string;
}

export interface AreaRestore {
  areas: AreaOut[];
  before: PlacedNote[];
}

export interface AreaUpdate {
  name?: string | null;
  parent_id?: string | null;
  position?: number | null;
}

export interface AskApplyIn {
  steps: StepIn[];
  key: string;
}

export interface AskIn {
  question: string;
}

export interface AskQuestionIn {
  question: string;
}

export interface AskStatusOut {
  on: boolean;
  why: string;
}

export interface AskUndoIn {
  undo: string;
}

export interface AskUndoneOut {
  undone: number;
  left: StepLeft[];
  partly: StepLeft[];
}

export interface AssistantApplyIn {
  day: string;
  top: string[];
}

export type Attendance = "attended" | "skipped" | "partial";

export interface AutoIn {
  enabled: boolean;
  keep?: number;
  confirm_prune?: boolean;
}

export interface BacklinkOut {
  note_id: string;
  title: string;
  snippets: string[];
}

export interface BackupAutoOut {
  enabled: boolean;
  keep: number;
}

export interface BackupFileOut {
  name: string;
  created_at: string;
  size: number;
  encrypted: boolean;
  automatic: boolean;
  safety: boolean;
  kind: "manual" | "automatic" | "before-restore" | "before-put-back";
}

export interface BackupIn {
  passphrase?: string | null;
}

export interface BackupMadeOut {
  folder: string;
  last: BackupFileOut | null;
  last_safety: BackupFileOut | null;
  count: number;
  auto_count: number;
  safety_count: number;
  safety_bytes: number;
  safety_big: boolean;
  safety_old: BackupFileOut[];
  safety_keep_days: number;
  safety_keep_newest: number;
  backups: BackupFileOut[];
  foreign_entries: string[];
  staging_left: StagingLeftOut[];
  staging_other: string[];
  auto: BackupAutoOut;
  restore_notice: BackupNoticeOut | null;
  previous_copies: PreviousCopyOut[];
  auto_error: BackupProblemOut | null;
  restore_command: string;
  created: string;
}

export interface BackupNoticeOut {
  outcome: string;
  message: string;
  kept: string | null;
  at?: string | null;
}

export interface BackupProblemOut {
  message: string;
  at: string;
}

export interface BackupRestoredOut {
  folder: string;
  last: BackupFileOut | null;
  last_safety: BackupFileOut | null;
  count: number;
  auto_count: number;
  safety_count: number;
  safety_bytes: number;
  safety_big: boolean;
  safety_old: BackupFileOut[];
  safety_keep_days: number;
  safety_keep_newest: number;
  backups: BackupFileOut[];
  foreign_entries: string[];
  staging_left: StagingLeftOut[];
  staging_other: string[];
  auto: BackupAutoOut;
  restore_notice: BackupNoticeOut | null;
  previous_copies: PreviousCopyOut[];
  auto_error: BackupProblemOut | null;
  restore_command: string;
  restored_from: string | null;
  safety_backup: string;
  previous_data: string | null;
  note?: string | null;
  skipped?: string[] | null;
  restore_epoch: number;
}

export interface BackupStatusOut {
  folder: string;
  last: BackupFileOut | null;
  last_safety: BackupFileOut | null;
  count: number;
  auto_count: number;
  safety_count: number;
  safety_bytes: number;
  safety_big: boolean;
  safety_old: BackupFileOut[];
  safety_keep_days: number;
  safety_keep_newest: number;
  backups: BackupFileOut[];
  foreign_entries: string[];
  staging_left: StagingLeftOut[];
  staging_other: string[];
  auto: BackupAutoOut;
  restore_notice: BackupNoticeOut | null;
  previous_copies: PreviousCopyOut[];
  auto_error: BackupProblemOut | null;
  restore_command: string;
}

export interface BeginRecoveryIn {
  passphrase: string;
  email: string;
  questions: SecretsVaultQuestionIn[];
}

export interface BlockedTaskOut {
  task: TaskOut;
  waits_for: string[];
}

export interface BoardCardOut {
  id: string;
  ref_type: string;
  ref_id: string;
}

export interface BoardContentOut {
  board: BoardShownOut;
  items: BoardItemOut[];
  refs: Record<string, CardRefOut>;
}

export interface BoardImageOut {
  name: string;
  url: string;
}

export interface BoardImportedOut {
  board: BoardShownOut;
  imported: number;
  skipped: number;
  source: string;
}

export interface BoardIn {
  title?: string;
  template?: string;
  emoji?: string | null;
  locked?: boolean;
  project_id?: string | null;
}

export interface BoardItemOut {
  id: string;
  kind: string;
  x: number;
  y: number;
  w: number;
  h: number;
  z: number;
  text: string;
  color: string | null;
  style: Record<string, unknown>;
  ref_type: string | null;
  ref_id: string | null;
  from_id: string | null;
  to_id: string | null;
  updated_at?: string;
}

export interface BoardOriginOut {
  origin: OriginOut | null;
}

export interface BoardOut {
  id: string;
  title: string;
  emoji: string | null;
  viewport: Record<string, number>;
  version: number;
  locked: boolean;
  starred: boolean;
  is_template: boolean;
  project_id: string | null;
  area_id: string | null;
  pictures_open: number;
  created_at: string;
  updated_at: string;
  item_count: number;
  links_left: number;
  links_why: string;
  note_locked: string;
}

export interface BoardOutcomesKeptOut {
  kind: "task" | "note" | "item" | "project";
  id: string;
  title: string;
  reason: string;
}

export interface BoardOutcomesUndoIn {
  undo: string;
}

export interface BoardPatch {
  base?: Record<string, unknown> | null;
  save_key?: string | null;
  earlier_keys?: string[];
  title?: string | null;
  emoji?: string | null;
  viewport?: Record<string, number> | null;
}

export interface BoardRevisionOut {
  version: number;
  updated_at: string;
}

export interface BoardSavedOut {
  version: number;
  base_version: number;
  revisions: Record<string, string>;
  dropped: string[];
  rejected: RejectedItemOut[];
  gone: string[];
  merged: BoardItemOut[];
  skipped: string[];
  kept: BoardItemOut[];
}

export interface BoardShownOut {
  id: string;
  title: string;
  emoji: string | null;
  viewport: Record<string, number>;
  version: number;
  locked: boolean;
  starred: boolean;
  is_template: boolean;
  project_id: string | null;
  area_id: string | null;
  pictures_open: number;
  created_at: string;
  updated_at: string;
  item_count: number;
  links_left: number;
  links_why: string;
  note_locked: string;
}

export interface BoardVersionContentOut {
  version: BoardVersionShownOut;
  items: BoardItemOut[];
  refs: Record<string, CardRefOut>;
}

export interface BoardVersionOut {
  number: number;
  made_at: string;
  reason: string;
  name: string;
  changes: string;
  items: number;
}

export interface BoardVersionShownOut {
  number: number;
  made_at: string;
  reason: string;
  name: string;
  changes: string;
  items: number;
}

export interface BoardVersionSpaceOut {
  count: number;
  bytes: number;
  old_count: number;
  old_bytes: number;
  old_locked: number;
}

export interface BoardsChangesIn {
  upserts?: (Record<string, unknown>)[];
  deletes?: string[];
  delete_bases?: Record<string, string>;
  keep?: "tidy" | "draw" | "restore" | null;
}

export interface BoardsPurgedOut {
  purged: string[];
  skipped: string[];
}

export interface BookIn {
  title?: string;
  emoji?: string | null;
  description?: string;
}

export interface BookMoveIn {
  parent_id?: string | null;
  position?: number | null;
}

export interface BookNodeOut {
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

export interface BookOut {
  id: string;
  title: string;
  emoji: string | null;
  description: string;
}

export interface BookPatch {
  title?: string | null;
  emoji?: string | null;
  description?: string | null;
}

export interface BookTreeOut {
  book: BookOut;
  nodes: BookNodeOut[];
}

export interface Box {
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface BranchPointOut {
  text: string;
  depth: number;
  shortened: boolean;
}

export interface BurndownPointOut {
  day: string;
  remaining_minutes: number;
  ideal_minutes: number;
  scope_minutes: number;
}

export interface CalendarImportOut {
  id: string;
  filename: string;
  imported_at: string;
  window_start: string;
  window_end: string;
  events: number;
  series: number;
}

export interface CallCreate {
  title?: string;
  people?: string[];
  topic?: string | null;
  start_at: string;
  minutes: number;
  note?: string;
  rating?: number | null;
  kind?: string;
  project_id?: string | null;
}

export interface CapacityOut {
  capacity_minutes: number;
  planned_minutes: number;
  unestimated_count: number;
  done_minutes: number;
  remaining_capacity: number;
  load_ratio: number;
  overcommitted: boolean;
}

export type CaptureKind = "task" | "idea" | "note" | "call" | "meeting";

export interface CaptureOut {
  kind: string;
  task: TaskOut | null;
  note: NoteOut | null;
  warnings: string[];
  meeting: MeetingOut | null;
  series: Record<string, string> | null;
}

export interface CapturePreviewOut {
  kind: CaptureKind;
  title: string;
  tags: string[];
  priority: number;
  estimate_minutes: number | null;
  scheduled_date: string | null;
  due_date: string | null;
  project_hint: string | null;
  project_name: string | null;
  with_token: string | null;
  with_name: string | null;
  with_choices: string[];
  people: string[];
  start_time: string | null;
  repeat: string | null;
  unparsed: string[];
  warnings: string[];
}

export interface CaptureReadByAiOut {
  line: string;
  model: string;
  preview: CapturePreviewOut;
  warning?: string;
}

export interface CaptureRequest {
  text: string;
  original?: string | null;
  scheduled_date?: string | null;
  project_id?: string | null;
  client_key?: string | null;
}

export interface CardRefOut {
  title: string;
  missing?: boolean;
  status?: string;
  due_date?: string | null;
  kind?: string;
  excerpt?: string;
  locked?: boolean;
}

export interface CareerEvidenceOut {
  fact: FactOut;
  document_title: string;
  origin: "user" | "suggestion";
  score: number | null;
  note: string;
}

export interface CareerLinkIn {
  fact_id: string;
  note?: string;
}

export interface CareerMatrixOut {
  levels: LevelOut[];
  evidence_pool: number;
  disclaimer: string;
}

export interface CareerRowOut {
  expectation: ExpectationOut;
  evidence: CareerEvidenceOut[];
  suggestion_count: number;
  goals: GoalRefOut[];
}

export interface CategoryOut {
  category: string;
  rows: SkillsRowOut[];
}

export interface CheckIn {
  done?: boolean;
  day?: string | null;
}

export interface ChecklistIn {
  name: string;
  lines: string;
}

export interface ChecklistOut {
  id: string;
  name: string;
  lines: string[];
  uses: number;
  created_at: string;
  updated_at: string;
}

export interface ChecklistsApplyIn {
  day?: string | null;
  title?: string;
}

export interface ChoicesOut {
  meetings: MeetingChoice[];
  notes: NoteChoice[];
}

export interface ChunkOut {
  id: string;
  seq: number;
  page_start: number | null;
  page_end: number | null;
  section: string | null;
  text: string;
  char_start: number;
  char_end: number;
  extractor_version: string;
}

export interface ClaimIn {
  upload: string;
  owner_id: string;
}

export interface CleanSafetyIn {
  confirm?: boolean;
  names?: string[];
}

export interface ColumnIn {
  id: string;
  width?: number | null;
}

export interface ColumnTaskOut {
  id: string;
  title: string;
  priority: number;
  waits_for: string[];
}

export interface ConfirmIn {
  code: string;
  new_passphrase?: string | null;
  own_passphrase_ok?: boolean;
}

export interface ConnectIn {
  address: string;
  understood?: boolean;
  own_passphrase_ok?: boolean;
}

export interface ContentAddIn {
  target_id: string;
  target_rev: number;
  piece: string;
  key?: string;
}

export interface ContentAddedOut {
  target: NoteOut;
  undo: ContentUndoIO;
}

export interface ContentMoveIn {
  source_id: string;
  source_rev: number;
  piece: string;
  left?: string | null;
  link?: string;
  target_id?: string | null;
  target_rev?: number | null;
  title?: string;
  under?: number | null;
  allow_locked?: boolean;
  key?: string;
}

export interface ContentMovedOut {
  source: NoteOut;
  target: NoteOut;
  undo: ContentUndoIO;
  links_updated: number;
  links_kept: number;
  links_locked: number;
}

export interface ContentStep {
  id: string;
  rev: number;
  version: number;
}

export interface ContentUndoIO {
  source?: ContentStep | null;
  target?: ContentStep | null;
  created?: string | null;
  created_rev?: number;
  links?: ContentStep[];
  key?: string;
}

export interface ContentUndoneOut {
  links_kept: number;
}

export interface CopyChangeIn {
  enabled: boolean;
  folder: string;
  keep?: number | null;
  remind_days: number;
  confirm_delete?: boolean;
  create?: boolean;
}

export interface CopyCheckIn {
  passphrase: string;
}

export interface CopyIn {
  template?: boolean;
}

export interface CopyLastOut {
  at: string;
  name: string;
  size: number;
}

export interface CopyOpensOut {
  opens: boolean;
}

export interface CopySetUpIn {
  folder: string;
  passphrase: string;
  create?: boolean;
}

export interface CopyStatusOut {
  configured: boolean;
  enabled: boolean;
  damaged: boolean;
  folder: string;
  keep: number | null;
  remind_days: number;
  running: boolean;
  last: CopyLastOut | null;
  copies: number;
  used: number;
  free: number | null;
  same_disk: boolean;
  problem: string | null;
  warning: string | null;
  service: string | null;
  service_sure: boolean;
  keep_min: number;
  keep_note: string | null;
  reminder: string | null;
}

export interface CreateIn {
  passphrase?: string | null;
  suggest?: boolean;
}

export interface CrumbOut {
  id: string;
  title: string;
  kind: TaskKind;
}

export interface DailyPlanOut {
  day: string;
  capacity_minutes: number;
  objective: string;
  top_priority_ids: string[];
  review: DailyReviewOut;
  updated_at: string | null;
  capacity_mode: "auto" | "manual";
}

export interface DailyPlanUpdate {
  base?: Record<string, unknown> | null;
  save_key?: string | null;
  earlier_keys?: string[];
  objective?: string | null;
  capacity_minutes?: number | null;
  top_priority_ids?: string[] | null;
  capacity_mode?: string | null;
}

export interface DailyReviewOut {
  unfinished: string;
  blockers: string;
  learning: string;
  wins: string;
  tomorrow_first_task: string;
  completed_at: string | null;
}

export interface DailyReviewUpdate {
  base?: Record<string, unknown> | null;
  save_key?: string | null;
  earlier_keys?: string[];
  unfinished?: string | null;
  blockers?: string | null;
  learning?: string | null;
  wins?: string | null;
  tomorrow_first_task?: string | null;
  complete?: boolean;
}

export interface DatesParseOut {
  results: (ParsedWhenOut | null)[];
}

export interface DatesParseRequest {
  texts: string[];
}

export interface DayMarksOut {
  day: string;
  meetings: number;
  planned: number;
  due: number;
  done: number;
}

export interface DayReviewDraftOut {
  completed: string[];
  unfinished: string;
  blockers: string;
  tomorrow_first_task: string;
}

export interface DayRolledOut {
  target: string;
  tasks: TaskOut[];
  moved: number;
  held: number;
  past_due: number;
  undo: UndoRecordOut[];
}

export interface DayTimeOut {
  day: string;
  work_minutes: number;
  meeting_minutes: number;
  meeting_minutes_total: number;
  available_minutes: number;
  capacity_minutes: number;
}

export interface DeckIn {
  title?: string;
  slides: SlideIn[];
}

export interface DefaultEstimateBody {
  minutes: number;
  items?: AppliedItem[];
}

export interface DeletedBoardOut {
  id: string;
  title: string;
  emoji: string | null;
  viewport: Record<string, number>;
  version: number;
  locked: boolean;
  starred: boolean;
  is_template: boolean;
  project_id: string | null;
  area_id: string | null;
  pictures_open: number;
  created_at: string;
  updated_at: string;
  item_count: number;
  links_left: number;
  links_why: string;
  note_locked: string;
  deleted_at: string;
}

export interface DeletedNoteOut {
  id: string;
  title: string;
  deleted_at: string;
  locked: boolean;
}

export interface DialogueAgainIn {
  line: string;
  on: boolean;
}

export interface DialogueBeforeOut {
  id: string;
  title: string;
  day: string;
  note: DialogueNoteOut;
  agreements: AgreementOut[];
}

export interface DialogueContentOut {
  items: DialogueItemOut[];
  ask: string;
  agree: string;
}

export interface DialogueDeletedOut {
  undo_token: string;
}

export interface DialogueFieldIn {
  base?: Record<string, unknown> | null;
  save_key?: string | null;
  earlier_keys?: string[];
  name: "ask" | "agree" | "changed" | "learned" | "next" | "text" | "title";
  item?: string | null;
  text: string;
}

export interface DialogueFieldOut {
  text: string;
}

export interface DialogueGoneOut {
  id: string;
  item: string | null;
  head: boolean;
  text: string;
  again: boolean;
}

export interface DialogueIdOut {
  id: string;
}

export interface DialogueIn {
  id: string;
  title: string;
  kind?: "review" | "development" | "other";
  day: string;
  period_from?: string | null;
  period_to?: string | null;
  person_id?: string | null;
  review_id?: string | null;
  meeting_id?: string | null;
}

export interface DialogueItemIn {
  id: string;
  kind: "task" | "evidence" | "skill" | "goal" | "document" | "note" | "review" | "own";
  ref?: string;
  text?: string;
  changed?: string;
  learned?: string;
  next?: string;
  at?: number | null;
}

export interface DialogueItemOut {
  id: string;
  kind: "task" | "evidence" | "skill" | "goal" | "document" | "note" | "review" | "own";
  ref: string;
  text: string;
  changed: string;
  learned: string;
  next: string;
  source: string;
}

export interface DialogueNoteOut {
  id: string | null;
  title: string;
  state: "none" | "live" | "locked" | "trash";
}

export interface DialogueOrderIn {
  ids: string[];
}

export interface DialogueOut {
  id: string;
  title: string;
  kind: "review" | "development" | "other";
  day: string;
  period_from: string;
  period_to: string;
  person_id: string | null;
  person: string;
  review_id: string | null;
  note: DialogueNoteOut;
  sealed: boolean;
  content: DialogueContentOut | null;
  before: DialogueBeforeOut | null;
  gone: DialogueGoneOut[];
  older: number;
}

export interface DialoguePageIn {
  new?: boolean;
}

export interface DialoguePageOut {
  id: string;
  title: string;
  added: boolean;
  rev: number;
  undo: number | null;
  left_out: string[];
}

export interface DialoguePageUndoIn {
  rev: number;
  version: number;
}

export interface DialoguePatch {
  base?: Record<string, unknown> | null;
  save_key?: string | null;
  earlier_keys?: string[];
  title?: string | null;
  kind?: "review" | "development" | "other" | null;
  day?: string | null;
  period_from?: string | null;
  period_to?: string | null;
  person_id?: string | null;
  review_id?: string | null;
}

export interface DialogueRowOut {
  id: string;
  title: string;
  kind: "review" | "development" | "other";
  day: string;
  period_from: string;
  period_to: string;
  person_id: string | null;
  person: string;
}

export interface DialogueUndoIn {
  token: string;
}

export type DocStatus = "queued" | "processing" | "ready" | "needs_ocr" | "failed";

export interface DocumentDetail {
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
  chunks: ChunkOut[];
}

export interface DocumentOut {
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

export interface DocumentPatch {
  base?: Record<string, unknown> | null;
  save_key?: string | null;
  earlier_keys?: string[];
  title?: string | null;
  kind?: string | null;
}

export interface DoneTaskOut {
  id: string;
  title: string;
  at: string;
}

export interface DraftIn {
  wish: string;
  current?: string;
  error?: string;
}

export interface DraftOut {
  sections: Record<string, string[]>;
  dropped: ([string, string])[];
  model: string;
  template: string;
  sources: Record<string, string>;
  flags: Record<string, string>;
  derived: Record<string, string>;
  locked: number;
}

export interface DrawProposalOut {
  title: string;
  text: string;
}

export interface DrawSuggestOut {
  proposals: DrawProposalOut[];
  model: string;
  locked: number;
}

export interface DrawTextOut {
  text: string;
  model: string;
  locked: number;
}

export interface DrawingIn {
  client_key?: string | null;
}

export interface DrawingOut {
  board_id: string;
  title: string;
}

export interface DrawnIn {
  id: string;
  name: string;
  files?: ("pdf" | "png" | "svg" | "txt")[];
  problem?: string;
}

export interface DroppedOut {
  text: string;
  reason: string;
}

export interface DueOut {
  kind: "month" | "bimonth" | "quarter" | "year";
  period: string;
  label: string;
  review_id: string | null;
  status: "draft" | "final" | null;
  in_progress: boolean;
}

export type EntityType = "task" | "note" | "project" | "day" | "page" | "chunk" | "board";

export interface EntryIn {
  id: string;
  kind: EntryKind;
  title: string;
  username?: string;
  secret?: string;
  url?: string;
  notes?: string;
  fields?: FieldIn[];
}

export type EntryKind = "login" | "key" | "note";

export interface EstimateStampOut {
  id: string;
  stamp: string;
}

export interface EstimatesGivenOut {
  minutes: number;
  ids: string[];
  items: EstimateStampOut[];
}

export interface EstimatesUndoneOut {
  restored: number;
}

export interface EvidenceLinkedOut {
  origin: string;
}

export interface Expect {
  expected_rev?: number | null;
  expected_stamp?: string | null;
}

export interface ExpectationEvidenceOut {
  id: string;
  origin: string;
}

export interface ExpectationIn {
  level: string;
  text: string;
  competency?: string | null;
}

export interface ExpectationOut {
  id: string;
  level: string;
  text: string;
  competency: string | null;
  source_fact_id: string | null;
  position: number;
  created_at: string;
  updated_at: string;
  skipped: string[];
}

export interface ExpectationPatch {
  level?: string | null;
  text?: string | null;
  competency?: string | null;
}

export interface ExplainIn {
  original: string;
  improved: string;
}

export interface ExportIn {
  include_locked?: boolean;
  readable_by_anyone?: boolean;
  separator?: "," | ";";
  boards?: DrawnIn[];
}

export interface ExportedBoardOut {
  id: string;
  title: string;
  name: string;
  locked: boolean;
}

export interface FactOut {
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
  status: "proposed" | "accepted" | "rejected";
  model: string;
  prompt_template: string;
  note: string;
}

export interface FactPatch {
  status?: string | null;
  statement?: string | null;
  note?: string | null;
}

export interface FactRef {
  fact_id: string;
}

export interface FactRunOut {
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

export interface FactsOut {
  run: FactRunOut | null;
  facts: FactOut[];
}

export interface FieldIn {
  id: string;
  name: string;
  value?: string | null;
  hidden?: boolean;
}

export interface FileIn {
  starred?: boolean | null;
  project_id?: string | null;
  area_id?: string | null;
}

export interface FilterIn {
  property: string;
  op: "is" | "empty" | "overdue" | "week" | "before" | "after";
  value?: boolean | number | string | null;
}

export interface FilterModel {
  home?: NoteHome | null;
  project_id?: string | null;
  area_id?: string | null;
  kind?: NoteKind | null;
  tags?: string[];
  person_id?: string | null;
  text?: string | null;
  starred?: boolean | null;
  date_field?: string;
  date_range?: string | null;
  date_from?: string | null;
  date_to?: string | null;
}

export interface ForgottenOut {
  undo: string;
}

export interface FoundBoard {
  id: string;
  snippet: string;
}

export interface FromTemplateIn {
  template_id: string;
  title?: string;
  blanks?: Record<string, string> | null;
}

export interface GenerateIn {
  kind?: "words" | "password";
  words?: number;
  separator?: string;
  length?: number;
  groups?: string[];
  avoid_look_alikes?: boolean;
}

export interface GoalIn {
  title: string;
  horizon: "year" | "quarter" | "month";
  period?: string | null;
  description?: string;
  parent_id?: string | null;
  progress_mode?: "auto" | "manual" | "metric";
  manual_progress?: number | null;
  metric_unit?: string | null;
  metric_start?: number | null;
  metric_target?: number | null;
  metric_current?: number | null;
  emoji?: string | null;
}

export interface GoalOut {
  id: string;
  title: string;
  description: string;
  horizon: "year" | "quarter" | "month";
  period: string;
  parent_id: string | null;
  status: "active" | "achieved" | "paused" | "dropped";
  progress_mode: "auto" | "manual" | "metric";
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
  skipped: string[];
}

export interface GoalPatch {
  title?: string | null;
  horizon?: "year" | "quarter" | "month" | null;
  period?: string | null;
  description?: string | null;
  parent_id?: string | null;
  status?: "active" | "achieved" | "paused" | "dropped" | null;
  progress_mode?: "auto" | "manual" | "metric" | null;
  manual_progress?: number | null;
  metric_unit?: string | null;
  metric_start?: number | null;
  metric_target?: number | null;
  metric_current?: number | null;
  emoji?: string | null;
  position?: number | null;
}

export interface GoalRefOut {
  id: string;
  title: string;
  period: string;
  progress: number | null;
  status: "active" | "achieved" | "paused" | "dropped";
}

export interface GoalTaskIn {
  title: string;
  estimate_minutes?: number | null;
}

export interface GoalsLinkIn {
  id: string;
}

export interface GoalsNodeOut {
  goal: GoalOut;
  progress: ProgressOut;
  pace: "active" | "achieved" | "paused" | "dropped" | "ahead" | "on track" | "behind" | "not started" | "upcoming" | "ended";
  step: StepOut | null;
  period_start: string;
  period_end: string;
  expectation_ids: string[];
  project_ids: string[];
  skill_ids: string[];
  children: GoalsNodeOut[];
}

export interface GoalsTreeOut {
  year: number;
  roots: GoalsNodeOut[];
}

export interface GraphEdgeOut {
  source: string;
  target: string;
}

export interface GraphNodeOut {
  id: string;
  title: string;
  kind: string;
  ghost: boolean;
  degree: number;
}

export interface HTTPValidationError {
  detail: ValidationError[];
}

export interface HabitIn {
  name: string;
  cadence?: string;
  emoji?: string | null;
}

export interface HabitOut {
  id: string;
  name: string;
  created_at: string;
  emoji: string | null;
  cadence: "daily" | "weekdays" | "weekly";
  archived: boolean;
  position: number;
}

export interface HabitRowOut {
  id: string;
  name: string;
  created_at: string;
  emoji: string | null;
  cadence: "daily" | "weekdays" | "weekly";
  archived: boolean;
  position: number;
  done_today: boolean;
  streak: number;
  rate_30d: number;
  last_7: boolean[];
}

export interface HealthOut {
  status: string;
  version: string;
  schema_version: number;
  data_dir: string;
  demo: boolean;
  ai: Record<string, unknown>;
  restore_epoch: number;
  restoring: boolean;
  workspace: string;
  restore_notice: string | null;
  backup_problem: string | null;
  copy_reminder: string | null;
  build: string;
  disk_full: string | null;
  disk_low: string | null;
  disk_help: string | null;
}

export interface HeldMeetingOut {
  id: string;
  title: string;
  start_at: string;
  all_day: boolean;
  minutes: number;
  people: string[];
}

export interface HintOut {
  fact: FactOut;
  document_title: string;
  score: number;
  shared: string[];
  similarity: number | null;
}

export interface HitOut {
  document_id: string;
  document_title: string;
  chunk_id: string;
  page_start: number | null;
  page_end: number | null;
  section: string | null;
  snippet: string;
}

export interface HoldsGoalOut {
  goal: HoldsLineOut;
  done: number;
  lines: HoldsLineOut[];
}

export interface HoldsHandedOut {
  person_id: string;
  name: string;
  total: number;
  lines: HoldsLineOut[];
}

export interface HoldsLineOut {
  key: string;
  kind: "task" | "evidence" | "skill" | "goal" | "document" | "note" | "review";
  ref: string;
  text: string;
  target: string;
  at: string | null;
  tag: string;
  detail: string;
  goals: string[];
}

export interface HoldsMoreOut {
  lines: HoldsLineOut[];
  total: number;
}

export interface HoldsOut {
  weeks: string[];
  projects: HoldsProjectOut[];
  goals: HoldsGoalOut[];
  evidence: HoldsLineOut[];
  evidence_total: number;
  skills: HoldsLineOut[];
  feedback: HoldsLineOut[];
  handed: HoldsHandedOut[];
  review: HoldsLineOut[];
  review_label: string;
  recorded_since: string | null;
}

export interface HoldsProjectOut {
  id: string;
  name: string;
  emoji: string | null;
  done: number;
  lines: HoldsLineOut[];
  stories: HoldsLineOut[];
  weeks: number[];
  meetings: number[];
}

export interface HomeOut {
  home: NoteHome;
  name: string;
  standard_name: string;
  count: number;
}

export interface HomesOut {
  homes: HomeOut[];
  projects: ProjectHomeOut[];
  areas: AreaCountOut[];
  views: ViewOut[];
}

export interface IcsImportIn {
  filename?: string;
  content: string;
  remove_missing?: boolean;
}

export interface IcsImportOut {
  events: number;
  created: number;
  updated: number;
  cancelled: number;
  series: number;
  window_start: string;
  window_end: string;
  removable: RemovableMeetingOut[];
  marked_cancelled: number;
}

export interface IdIn {
  id: string;
}

export interface IdeaOut {
  text: string;
  item_ids: string[];
}

export interface IdeasIn {
  frame_id?: string | null;
  item_ids?: string[];
  count?: number;
}

export interface IdeasOut {
  board_id: string;
  model: string;
  sources: SourceOut[];
  read: number;
  not_read: number;
  locked: number;
  shortened: number;
  ideas: IdeaOut[];
}

export interface ImproveIn {
  style?: string;
  body?: string | null;
}

export interface IngestOut {
  document: DocumentOut;
  duplicate: boolean;
}

export interface InsightsOut {
  start: string;
  end: string;
  days: DayTimeOut[];
  meeting_minutes: number;
  work_minutes: number;
  available_minutes: number;
  meetings_count: number;
  calls_count: number;
  by_person: RankedOut[];
  by_topic: RankedOut[];
  by_series: SeriesRankOut[];
  rated_minutes: number;
  avg_rating: number | null;
  reconsider: (Record<string, unknown>)[];
}

export interface Item {
  x?: number;
  y?: number;
  w?: number;
  h?: number;
  type: "shape" | "line" | "table" | "picture";
  id?: string | null;
  geom?: "rect" | "round" | "ellipse" | "diamond" | "cylinder" | "cloud" | "document" | "hexagon" | "parallelogram" | "triangle" | "callout" | "none" | null;
  fill?: string | null;
  line?: string | null;
  line_width?: number;
  radius?: number;
  text?: TextIn | null;
  label?: boolean;
  points?: ([number, number])[];
  arrow?: boolean;
  color?: string | null;
  width?: number;
  dash?: boolean;
  opacity?: number;
  start_arrow?: boolean;
  end_arrow?: boolean;
  from?: string | null;
  to?: string | null;
  rows?: string[][];
  widths?: number[];
  header?: boolean;
  header_fill?: string;
  name?: string | null;
  data?: string | null;
}

export interface ItemsOut {
  board_id: string;
  undo: string | null;
  repeated: boolean;
  item_ids: string[];
  moved: string[];
  left_out: Record<string, number>;
}

export interface LLMConfig {
  enabled: boolean;
  preset: string;
  base_url: string;
  model: string;
  api_key_env: string;
  reasoning_effort: string;
  temperature: number;
  max_tokens: number;
  context_limit: number;
  timeout_seconds: number;
  embedding_model: string;
}

export interface LevelOut {
  level: string;
  total: number;
  covered: number;
  rows: CareerRowOut[];
}

export interface LineChange {
  key: string;
  remove?: string;
  add?: string;
}

export interface LineUse {
  source: string;
  key: string;
}

export interface LinesIn {
  base?: Record<string, unknown> | null;
  save_key?: string | null;
  earlier_keys?: string[];
  key: string;
  text: string;
}

export interface LinesOut {
  text: string;
}

export interface LinkCreate {
  source_type: EntityType;
  source_id: string;
  target_type: EntityType;
  target_id: string;
}

export interface LinkMentionIn {
  source_id: string;
}

export interface LinkOut {
  id: string;
  source_type: EntityType;
  source_id: string;
  target_type: EntityType;
  target_id: string;
  created_at: string;
}

export interface LockIdleIn {
  idle_minutes: number;
}

export interface LockSetUpOut {
  configured: boolean;
  unlocked: boolean;
  seconds_left: number;
  idle_minutes: number;
  idle_choices: number[];
  pictures_running?: boolean;
  pictures_encrypted?: number;
  locked_notes?: string[];
  recovery_key: string;
}

export interface LockStateOut {
  configured: boolean;
  unlocked: boolean;
  seconds_left: number;
  idle_minutes: number;
  idle_choices: number[];
  pictures_running?: boolean;
  pictures_encrypted?: number;
  locked_notes?: string[];
}

export interface LockUnlockIn {
  password?: string | null;
  recovery_key?: string | null;
}

export interface LoggedTimeOut {
  id: string;
  title: string;
  minutes: number;
}

export interface LookOut {
  closed: boolean;
  items: UnusedOut[];
  waiting: number;
  unknown: number;
  unreadable: boolean;
}

export interface MadeFromOut {
  id: string;
  title: string;
  is_template: boolean;
}

export interface MadeTask {
  item_id: string;
  task_id: string;
  title: string;
}

export interface MandalaCellIn {
  base?: Record<string, unknown> | null;
  save_key?: string | null;
  earlier_keys?: string[];
  text: string;
}

export interface MandalaCellOut {
  text: string;
  task_id: string | null;
  done: boolean;
}

export interface MandalaDoneIn {
  done: boolean;
}

export interface MandalaIn {
  topic?: string;
}

export interface MandalaOut {
  id: string;
  topic: string;
  created_at: string;
  updated_at: string;
  cells: Record<string, MandalaCellOut>;
}

export interface MarkDone {
  note_id: string;
  position: number;
  digest: string;
  rev: number;
  kind: "question" | "follow up";
  done: boolean;
}

export interface MarkOut {
  kind: string;
  done: boolean;
}

export interface MarkedLineOut {
  position: number;
  digest: string;
  heading: string;
  text: string;
  marks: MarkOut[];
  people: string[];
}

export interface MarkedNoteOut {
  note_id: string;
  title: string;
  rev: number;
  date: string;
  meeting_id: string | null;
  meeting: string | null;
  lines: MarkedLineOut[];
}

export interface MarksOut {
  notes: MarkedNoteOut[];
  people: Record<string, string>;
}

export interface MeetingBlockOut {
  start: string;
  end: string;
  minutes: number;
  id: string;
  title: string;
  kind: string;
  attending: boolean;
}

export interface MeetingChoice {
  id: string;
  title: string;
  start_at: string;
}

export type MeetingKind = "meeting" | "call";

export interface MeetingNoteOpen {
  deleted?: "restore" | "new" | null;
  use?: string | null;
}

export interface MeetingNoteOut {
  note_id: string;
  deleted: boolean;
}

export interface MeetingOut {
  id: string;
  source: "ics" | "manual";
  kind: MeetingKind;
  title: string;
  start_at: string;
  end_at: string;
  all_day: boolean;
  location: string | null;
  organizer: string | null;
  series_key: string | null;
  status: Attendance | null;
  effective_status: Attendance;
  counted_minutes: number;
  duration_minutes: number;
  attended_minutes: number | null;
  rating: number | null;
  note: string;
  topic: string | null;
  people: string[];
  project_id: string | null;
  series_default_status: "attending" | "skipped" | null;
  cadence: string | null;
  source_cancelled: boolean;
  upcoming: boolean;
  note_id: string | null;
  note_from: OldNoteOut | null;
  off_pattern: boolean;
}

export interface MeetingPageOut {
  meeting_id: string;
  title: string;
  start_at: string;
  all_day: boolean;
  people: string[];
  last_time: OpenPointsOut;
  box_unlocked: boolean;
}

export interface MeetingUpdate {
  base?: Record<string, unknown> | null;
  save_key?: string | null;
  earlier_keys?: string[];
  status?: string | null;
  attended_minutes?: number | null;
  rating?: number | null;
  note?: string | null;
  topic?: string | null;
  people?: string[] | null;
  title?: string | null;
  start_at?: string | null;
  minutes?: number | null;
  kind?: string | null;
  project_id?: string | null;
  clear_status?: boolean;
}

export interface MentionOut {
  note_id: string;
  title: string;
  count: number;
  snippets: string[];
}

export interface MetOut {
  id: string;
  name: string;
  meetings: number;
  last_at: string;
}

export interface MindMapPlanIn {
  note_id: string;
  levels?: number;
  headings_only?: boolean;
}

export interface MindMapPlanOut {
  title: string;
  locked: boolean;
  points: BranchPointOut[];
  count: number;
  left_out: number;
  too_deep: number;
  limit: number;
}

export interface MinutesLineOut {
  text: string;
  based_on: string[];
}

export interface MinutesOut {
  title: string;
  markdown: string;
  model: boolean;
  left_out: string[];
}

export interface MinutesSummaryOut {
  lines: MinutesLineOut[];
  left_out: number;
  whole: boolean;
  locked: number;
}

export interface MoveAllIn {
  source: PlaceIn;
  to: PlaceIn;
  sub_folders?: boolean;
}

export interface MovedOut {
  moved: number;
  before: PlacedNote[];
  missing: string[];
  inbox: string[];
}

export interface NameIn {
  name?: string;
}

export interface NamedOut {
  id: string;
  name: string;
}

export interface NewParentIn {
  kind: "epic" | "story";
  title: string;
  parent_id?: string | null;
}

export interface NodeIn {
  book_id: string;
  kind: string;
  title?: string;
  parent_id?: string | null;
  body?: string;
  emoji?: string | null;
  copy_label?: string | null;
  client_key?: string | null;
}

export type NodeKind = "chapter" | "section" | "page";

export interface NodePatch {
  title?: string | null;
  emoji?: string | null;
  body?: string | null;
  tags?: string[] | null;
  rating?: number | null;
  base_rev?: number | null;
  keep_stored?: boolean;
}

export interface NoteChoice {
  id: string;
  title: string;
}

export interface NoteConnectionsOut {
  outgoing: OutgoingLinkOut[];
  backlinks: BacklinkOut[];
  unlinked: MentionOut[];
  outline: OutlineEntryOut[];
}

export interface NoteCreate {
  title?: string;
  body?: string;
  kind?: NoteKind;
  home?: NoteHome | null;
  project_id?: string | null;
  area_id?: string | null;
  note_date?: string | null;
  tags?: string[];
  copy_label?: string | null;
  client_key?: string | null;
  locked?: boolean;
  copy_of?: string | null;
}

export interface NoteFileOut {
  name: string;
  url: string;
}

export interface NoteGraphOut {
  nodes: GraphNodeOut[];
  edges: GraphEdgeOut[];
}

export type NoteHome = "inbox" | "project" | "area" | "library" | "archive";

export interface NoteHomesMoveIn {
  items: PlacedNote[];
  undo?: boolean;
}

export interface NoteHomesUndoIn {
  before?: PlacedNote[];
  areas?: AreaOut[];
  views?: ViewOut[];
  renamed?: Record<string, string>;
  new_areas?: string[];
  new_project?: string | null;
  boards?: PlacedNote[];
}

export interface NoteHomesUndoneOut {
  moved: number;
  missing: string[];
  kept: string[];
  inbox: string[];
}

export type NoteKind = "general" | "journal" | "meeting" | "technical" | "project" | "idea" | "learning" | "career_evidence" | "template";

export interface NoteLineIn {
  text: string;
  note_id?: string | null;
  under?: number | null;
  under_text?: string;
  first?: boolean;
  create_note?: boolean;
  create_heading?: boolean;
  recent?: string[];
  key?: string | null;
  shown?: NoteLineShown | null;
}

export interface NoteLineOut {
  note_id: string;
  title: string;
  line: string;
  link_id: string;
}

export interface NoteLinePlanOut {
  status: string;
  message: string;
  note_id: string | null;
  title: string;
  journal: boolean;
  new_note: boolean;
  heading: string | null;
  under: number;
  new_heading: boolean;
  first: boolean;
  line: string;
  line_clock: string | null;
  locked: boolean;
  headings: string[];
  suggestions: NoteLineRefOut[];
  recent: NoteLineRefOut[];
}

export interface NoteLinePutAwayIn {
  key: string;
  text: string;
  note_id?: string | null;
}

export interface NoteLinePutAwayOut {
  state: "arrived" | "kept" | "waiting";
  note_id: string | null;
}

export interface NoteLineRefOut {
  id: string;
  title: string;
  locked: boolean;
}

export interface NoteLineShown {
  note_id?: string | null;
  new_note?: boolean;
  heading?: string | null;
  new_heading?: boolean;
  first?: boolean;
}

export interface NoteLineUndoIn {
  note_id: string;
  rev: number;
  before?: string | null;
  line: string;
  at: number;
  above: string;
  count: number;
  made_note?: boolean;
  made_heading?: string | null;
}

export interface NoteLineUndoneOut {
  note: NoteOut | null;
}

export interface NoteMadeOut {
  board_id: string;
  undo: string | null;
  repeated: boolean;
  note_id: string;
  title: string;
  left_out: Record<string, number>;
}

export interface NoteOut {
  pictures_open: number;
  id: string;
  title: string;
  body: string;
  kind: NoteKind;
  project_id: string | null;
  home: NoteHome;
  area_id: string | null;
  note_date: string | null;
  tags: string[];
  version: number;
  created_at: string;
  updated_at: string;
  links_updated: number;
  links_why: string;
  links_locked: number;
  rev: number;
  locked: boolean;
  sealed: boolean;
  starred: boolean;
  dialogue_page: boolean;
  inline_tags: string[];
}

export interface NoteOutlineOut {
  id: string;
  title: string;
  rev: number;
  locked: boolean;
  sealed: boolean;
  headings: PartOut[];
}

export interface NotePointsOut {
  note_id: string;
  title: string;
  rev: number;
  updated_at: string;
  project_id: string | null;
  points: OpenPointOut[];
}

export interface NotePromptIn {
  note_id: string;
  prompt_id: string;
  values?: Record<string, string>;
  text: string;
}

export interface NotePromptsOut {
  pages: PromptPageOut[];
  why: string;
}

export type NoteSort = "updated" | "created" | "title";

export interface NoteSummaryOut {
  id: string;
  title: string;
  kind: NoteKind;
  home: NoteHome;
  project_id: string | null;
  area_id: string | null;
  note_date: string | null;
  tags: string[];
  inline_tags: string[];
  version: number;
  created_at: string;
  updated_at: string;
  locked: boolean;
  starred: boolean;
  preview: string;
}

export interface NoteTagOut {
  tag: string;
  count: number;
}

export interface NoteTitleOut {
  id: string;
  title: string;
  kind: string;
  updated_at: string;
}

export interface NoteTrashOut {
  items: DeletedNoteOut[];
  total: number;
  snapshot: string;
}

export interface NoteUpdate {
  title?: string | null;
  body?: string | null;
  kind?: NoteKind | null;
  project_id?: string | null;
  note_date?: string | null;
  tags?: string[] | null;
  snapshot?: boolean;
  base_rev?: number | null;
  propagate_links?: boolean;
  reason?: "autosave" | "saved" | "before improve" | "before restore" | "before raw delete" | "before raw convert" | "before rewrite" | "improved" | null;
  keep_stored?: boolean;
}

export interface NoteValuesOut {
  locked: boolean;
  sealed: boolean;
  values: Record<string, boolean | number | string | null>;
  choices: Record<string, OptionOut>;
}

export interface NoteVersionOut {
  note_id: string;
  version: number;
  title: string;
  body: string;
  created_at: string;
  reason: string;
}

export interface NotesImportedOut {
  created: string[];
  updated: string[];
  skipped: string[];
  renamed: string[];
  values: string[];
  kept_local: string[];
  conflicts: string[];
  errors: string[];
  places: string[];
  attachments_skipped: number;
  attachments_imported: number;
  dry_run: boolean;
}

export interface OldNoteOut {
  meeting_id: string;
  title: string;
  start_at: string;
}

export interface OneDriveFolderOut {
  path: string;
  suggested: string;
  how: string;
  note: string;
}

export interface OpenIn {
  kind: "month" | "bimonth" | "quarter" | "year";
  period: string;
}

export interface OpenPointOut {
  position: number;
  digest: string;
  heading: string;
  text: string;
  task: OpenTaskOut | null;
  people: string[];
}

export interface OpenPointsOut {
  notes: NotePointsOut[];
  people: Record<string, string>;
  projects: Record<string, string>;
}

export interface OpenTaskOut {
  id: string;
  task_id: string;
  title: string;
  status: string;
  scheduled_date: string | null;
}

export interface OptionIn {
  name: string;
  color?: string;
}

export interface OptionOut {
  id: string;
  name: string;
  color: string;
  gone: boolean;
}

export interface OptionRemove {
  replace_with?: string | null;
}

export interface OptionRemoved {
  property: PropertyOut;
  changed: string[];
}

export interface OptionRestore {
  notes: string[];
  replaced_with?: string | null;
  name?: string | null;
  color?: string | null;
}

export interface OptionUpdate {
  name?: string | null;
  color?: string | null;
}

export interface OriginOut {
  note_id: string;
  title: string;
  home: string;
}

export interface OriginalIn {
  where: "notes" | "boards";
  name: string;
  owner_id: string;
}

export interface OriginalOut {
  removed: boolean;
  used_by: string[];
}

export interface OutgoingLinkOut {
  title: string;
  note_id: string | null;
  heading: string | null;
  alias: string | null;
}

export interface OutlineEntryOut {
  level: number;
  text: string;
}

export interface OwnEvidenceIn {
  kind: string;
  statement: string;
  detail?: string;
  expectation_id?: string | null;
  skill_id?: string | null;
}

export interface PadArchiveOut {
  items: ArchivedPadOut[];
  total: number;
}

export interface PadIn {
  id?: string | null;
  title?: string;
  body?: string;
  position?: number | null;
}

export interface PadOut {
  id: string;
  title: string;
  body: string;
  position: number;
  created_at: string;
  updated_at: string;
  archived_at: string | null;
  rev: number;
}

export interface PadPatch {
  title?: string | null;
  body?: string | null;
  position?: number | null;
  expected_rev?: number | null;
  expected_stamp?: string | null;
}

export interface PadTrashOut {
  items: TrashedPadOut[];
  total: number;
  snapshot: string;
}

export interface PadWhere {
  state: "open" | "archived" | "deleted" | "missing";
  rev: number;
  updated_at: string | null;
}

export interface PadsEmptiedOut {
  removed: number;
  skipped: number;
}

export interface PageItemOut {
  id: string;
  title: string;
  updated_at: string;
  locked: boolean;
  emoji: string | null;
}

export interface PageMeetingOut {
  id: string;
  title: string;
  kind: string;
  start_at: string;
  all_day: boolean;
  series: boolean;
  note_id: string | null;
  note_locked: boolean;
  open_points: string[];
  open_total: number;
}

export interface PageOut {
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
  body: string;
  tags: string[];
  version: number;
  last_used_at: string | null;
  rating: number | null;
  created_at: string;
  rev: number;
}

export interface Para {
  runs: Run[];
  mark?: "bullet" | "number" | "check" | null;
  label?: string | null;
  indent?: number;
  done?: boolean;
}

export interface ParsedWhenOut {
  day: string | null;
  start_time: string | null;
  deadline: boolean;
}

export interface PartOut {
  level: number;
  text: string;
}

export interface PassphraseIn {
  current: string;
  new: string;
  own_passphrase_ok?: boolean;
}

export interface PasswordIn {
  new_password: string;
  current_password?: string | null;
  recovery_key?: string | null;
}

export interface PauseIn {
  paused: boolean;
}

export interface PersonDetailOut {
  id: string;
  name: string;
  role: string;
  meetings_90d: number;
  minutes_90d: number;
  last_met: string | null;
  next_meeting: string | null;
  talking_points: string;
  minutes_30d: number;
  avg_rating: number | null;
  meetings: PersonMeetingOut[];
  follow_ups: PersonFollowUpOut[];
  notes: PersonNoteOut[];
  handed: TaskOut[];
  handed_done: TaskOut[];
}

export interface PersonFollowUpOut {
  id: string;
  title: string;
  status: string;
  due_date: string | null;
}

export interface PersonIn {
  name: string;
  role?: string;
}

export interface PersonMeetingOut {
  id: string;
  title: string;
  kind: string;
  start_at: string;
  day: string;
  minutes: number;
  rating: number | null;
  note: string;
  upcoming: boolean;
  skipped: boolean;
  cancelled: boolean;
}

export interface PersonNoteOut {
  id: string;
  title: string;
  linked: boolean;
  snippet: string;
  updated_at: string;
}

export interface PersonPatch {
  base?: Record<string, unknown> | null;
  save_key?: string | null;
  earlier_keys?: string[];
  base_talking_points?: string | null;
  base_role?: string | null;
  name?: string | null;
  role?: string | null;
  talking_points?: string | null;
}

export interface PersonRowOut {
  id: string;
  name: string;
  role: string;
  meetings_90d: number;
  minutes_90d: number;
  last_met: string | null;
  next_meeting: string | null;
  follow_ups: number;
}

export interface PictureHitOut {
  entity_type: string;
  entity_id: string;
  title: string;
  snippet: string;
  picture: string;
}

export interface PictureReadIn {
  folder: "note-files" | "boards";
  name: string;
}

export interface PictureReadOut {
  words: number;
}

export interface PictureReadingOut {
  enabled: boolean;
  available: boolean;
  done: number;
  waiting: number;
}

export interface PlaceIn {
  home: NoteHome;
  project_id?: string | null;
  area_id?: string | null;
}

export interface PlacedNote {
  home: NoteHome;
  project_id?: string | null;
  area_id?: string | null;
  id: string;
}

export interface PlanIn {
  day?: string | null;
}

export interface PointIn {
  text: string;
  item_ids: string[];
}

export interface PointOut {
  text: string;
  item_ids: string[];
  flag: string | null;
}

export interface PointRef {
  note_id: string;
  position: number;
  digest: string;
  rev: number;
}

export interface PointTask {
  task_id: string;
  title: string;
  rev: number;
  version: number;
  was: "new" | "trash" | "purged" | "kept";
}

export interface PointTicked {
  rev: number;
}

export interface PointUndo {
  note_id: string;
  task_id: string;
  rev: number;
  version: number;
}

export interface PrepUndo {
  note_id: string;
  rev: number;
  version: number;
}

export interface PrepareIn {
  job: "week" | "meeting" | "notes";
  meeting_id?: string | null;
  note_ids?: string[];
}

export interface PreparedOut {
  id: string;
  title: string;
  added: boolean;
  rev: number;
  undo: number | null;
  there: string[];
  cleared: string[];
}

export interface PreviousCheckOut {
  checked_backup: string | null;
}

export interface PreviousCopyOut {
  name: string;
  path: string;
  size: number;
  own_files: string[];
}

export interface ProgressOut {
  value: number | null;
  basis: string;
  done: number;
  total: number;
}

export interface ProjectColumnOut {
  project: ProjectOut;
  in_progress: ColumnTaskOut[];
  in_progress_total: number;
  blocked: ColumnTaskOut[];
  blocked_total: number;
  last_activity: string | null;
}

export interface ProjectCountsOut {
  open: number;
  done: number;
}

export interface ProjectCreate {
  name: string;
  description?: string;
  area?: string | null;
  color?: string | null;
  emoji?: string | null;
  kind?: ProjectKind;
  next_step?: string;
}

export interface ProjectHomeOut {
  id: string;
  name: string;
  description: string;
  area: string | null;
  status: ProjectStatus;
  color: string | null;
  created_at: string;
  updated_at: string;
  emoji: string | null;
  kind: ProjectKind;
  next_step: string;
  count: number;
}

export type ProjectKind = "ongoing" | "outcome";

export interface ProjectOut {
  id: string;
  name: string;
  description: string;
  area: string | null;
  status: ProjectStatus;
  color: string | null;
  created_at: string;
  updated_at: string;
  emoji: string | null;
  kind: ProjectKind;
  next_step: string;
}

export interface ProjectPageOut {
  project: ProjectOut;
  open: number;
  done: number;
  done_latest: TaskOut[];
  done_week: number;
  in_progress: TaskOut[];
  in_progress_total: number;
  blocked: BlockedTaskOut[];
  blocked_total: number;
  next: TaskOut[];
  next_total: number;
  recent: TouchedOut[];
  notes: PageItemOut[];
  notes_total: number;
  boards: PageItemOut[];
  boards_total: number;
  meetings_next: PageMeetingOut[];
  meetings_last: PageMeetingOut[];
  people: MetOut[];
  people_total: number;
  weeks: WeekCountOut[];
  boards_from: string | null;
}

export type ProjectStatus = "active" | "paused" | "archived";

export interface ProjectToArea {
  parent_id?: string | null;
}

export interface ProjectUpdate {
  base?: Record<string, unknown> | null;
  save_key?: string | null;
  earlier_keys?: string[];
  name?: string | null;
  description?: string | null;
  area?: string | null;
  status?: ProjectStatus | null;
  color?: string | null;
  emoji?: string | null;
  kind?: ProjectKind | null;
  next_step?: string | null;
}

export interface PromptPageOut {
  id: string;
  title: string;
  book: string;
  rated: boolean;
}

export interface PropertyIn {
  name: string;
  type: PropertyType;
  options?: OptionIn[];
}

export interface PropertyOut {
  id: string;
  name: string;
  type: PropertyType;
  options: OptionOut[];
  position: number;
}

export type PropertyType = "choice" | "person" | "date" | "text" | "number" | "yesno";

export interface PropertyUpdate {
  name?: string | null;
  type?: PropertyType | null;
  position?: number | null;
}

export interface ProposalOut {
  day: string;
  placements: TaskBlockOut[];
  unplaced: TaskOut[];
}

export interface PurgeIn {
  boards: ShownBoard[];
}

export interface PutBackIn {
  confirm?: boolean;
}

export interface PutIn {
  meeting_id?: string | null;
  person_id?: string | null;
  keys?: string[];
  lines?: string[];
  deleted?: "restore" | "new" | null;
  again?: string[];
}

export interface QueuedOut {
  queued: number;
}

export interface RankedOut {
  name: string;
  minutes: number;
  count: number;
}

export interface RatingIn {
  level: number;
  note?: string;
}

export interface RatingOut {
  id: string;
  level: number;
  note: string;
  rated_at: string;
}

export interface RecoveryOffIn {
  passphrase: string;
  new_passphrase?: string | null;
  own_passphrase_ok?: boolean;
}

export interface RecurrenceIn {
  freq: string;
  interval?: number;
  weekdays?: number[];
  until?: string | null;
  count?: number | null;
}

export interface RejectedItemOut {
  id: string;
  reason: string;
}

export interface ReminderPrefsIn {
  enabled: boolean;
  meetings: boolean;
  meeting_lead: 1 | 2 | 5 | 10 | 15;
  timeboxes: boolean;
  due_today: boolean;
  renewals: boolean;
  desktop: boolean;
}

export interface ReminderPrefsOut {
  enabled: boolean;
  meetings: boolean;
  meeting_lead: number;
  timeboxes: boolean;
  due_today: boolean;
  renewals: boolean;
  desktop: boolean;
}

export interface ReminderTestOut {
  problem: string;
}

export interface RemindersHereOut {
  told: string[];
  hinted: string[];
  desktop: boolean;
  quiet: boolean;
  problem: string;
  prefs: ReminderPrefsOut | null;
}

export interface RemovableMeetingOut {
  id: string;
  title: string;
  start_at: string;
  keeps_notes: boolean;
}

export interface RemoveIn {
  items: StoredIn[];
}

export interface RemoveVersionsIn {
  before: string;
}

export interface RemovedOut {
  removed: number;
  bytes: number;
  kept: StorageKeptOut[];
}

export interface RenewIn {
  seen_due: string;
}

export interface RenewalIn {
  name: string;
  kind?: "subscription" | "password" | "licence" | "document" | "other";
  due_on: string;
  every_months?: number;
  remind_days?: number;
  cost?: string;
  note?: string;
}

export interface RenewalOut {
  id: string;
  name: string;
  kind: "subscription" | "password" | "licence" | "document" | "other";
  due_on: string;
  month_day: number;
  every_months: number;
  remind_days: number;
  cost: string;
  note: string;
  renewed_on: string | null;
  days_left: number;
  state: "over" | "soon" | "later";
}

export interface RenewalPatch {
  name?: string | null;
  kind?: "subscription" | "password" | "licence" | "document" | "other" | null;
  due_on?: string | null;
  every_months?: number | null;
  remind_days?: number | null;
  cost?: string | null;
  note?: string | null;
}

export interface ResetIn {
  code: string;
  answers: string[];
  new_passphrase: string;
  version?: string | null;
  open_anyway?: boolean;
  own_passphrase_ok?: boolean;
}

export interface RestoreIn {
  name: string;
  passphrase?: string | null;
  confirm?: boolean;
}

export interface RestructuredOut {
  name: string;
  moved: number;
  before: PlacedNote[];
  areas: AreaOut[];
  views: ViewOut[];
  renamed: Record<string, string>;
  new_areas: string[];
  new_project: string | null;
  boards: PlacedNote[];
}

export interface RevOut {
  rev: number;
}

export interface RevealIn {
  id: string;
  what: string;
  revision?: number | null;
}

export interface ReviewOut {
  id: string;
  kind: "month" | "bimonth" | "quarter" | "year";
  period: string;
  label: string;
  status: "draft" | "final";
  highlights: string;
  challenges: string;
  learnings: string;
  next_focus: string;
  snapshot: Record<string, unknown>;
  ai_model: string | null;
  ai_template: string | null;
  created_at: string;
  updated_at: string;
  finalized_at: string | null;
}

export interface ReviewPatch {
  base?: Record<string, unknown> | null;
  save_key?: string | null;
  earlier_keys?: string[];
  highlights?: string | null;
  challenges?: string | null;
  learnings?: string | null;
  next_focus?: string | null;
  ai_model?: string | null;
  ai_template?: string | null;
}

export interface RevisionIn {
  id: string;
  base_revision: number;
}

export interface RewriteIn {
  text: string;
  style: string;
  note_id?: string | null;
}

export interface RollOverRequest {
  to?: string | null;
}

export interface RollOverUndoRequest {
  items: (Record<string, unknown>)[];
}

export interface RollOverUndoneOut {
  restored: number;
  skipped: number;
}

export interface RollupOut {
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

export interface Run {
  t: string;
  b?: boolean;
  i?: boolean;
  u?: boolean;
  s?: boolean;
  href?: string | null;
}

export interface RunIn {
  day?: string | null;
  level?: string | null;
}

export interface RunOut {
  id: string;
  workflow: string;
  created_at: string;
  title: string;
  summary: string;
  actions: ActionOut[];
  notes: string[];
  status: "proposed" | "applied" | "dismissed";
  applied_at: string | null;
}

export interface ScheduledOut {
  meeting?: MeetingOut;
  series_key?: string;
  cadence?: string;
  title?: string;
}

export interface SchemasScheduleIn {
  title: string;
  day: string;
  start_time: string;
  minutes: number;
  people?: string[];
  topic?: string | null;
  location?: string | null;
  note?: string;
  kind?: string;
  recurrence?: RecurrenceIn | null;
  project_id?: string | null;
}

export interface ScopeIn {
  frame_id?: string | null;
  item_ids?: string[];
}

export interface SearchFoundOut {
  hits: SearchHitOut[];
  documents: SearchPassageOut[];
  similar: SearchHitOut[];
  similar_documents: SearchPassageOut[];
  pictures: PictureHitOut[];
  notices: string[];
}

export interface SearchHitOut {
  entity_type: EntityType;
  entity_id: string;
  title: string;
  snippet: string;
  score: number;
  home: string | null;
}

export interface SearchPassageOut {
  document_id: string;
  document_title: string;
  chunk_id: string;
  page_start: number | null;
  page_end: number | null;
  section: string | null;
  snippet: string;
}

export interface SearchWordsOut {
  tags: string[];
  people: string[];
  places: string[];
}

export interface SecretsVaultChangesIn {
  id: string;
  base_revision: number;
  title?: string | null;
  username?: string | null;
  secret?: string | null;
  url?: string | null;
  notes?: string | null;
  fields?: FieldIn[] | null;
}

export interface SecretsVaultIdleIn {
  minutes: number;
}

export interface SecretsVaultQuestionIn {
  question: string;
  answer: string;
}

export interface SecretsVaultUnlockIn {
  passphrase: string;
  version?: string | null;
  open_anyway?: boolean;
}

export interface SeriesEndedOut {
  removed: number;
  kept: number;
}

export interface SeriesOut {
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
  project_id: string | null;
  source: "ics" | "app";
  plan: Record<string, unknown> | null;
  people: string[];
  template_id: string | null;
}

export interface SeriesPlanPatch {
  title?: string | null;
  start_time?: string | null;
  minutes?: number | null;
  recurrence?: RecurrenceIn | null;
  people?: string[] | null;
  topic?: string | null;
  location?: string | null;
  kind?: string | null;
  project_id?: string | null;
}

export interface SeriesPlanSavedOut {
  series_key: string;
  cadence: string;
  title: string;
  kept: number;
}

export interface SeriesRankOut {
  series_key: string;
  title: string;
  minutes: number;
  count: number;
  rating: number | null;
}

export interface SeriesSavedOut {
  series_key: string;
  default_status: string;
}

export interface SeriesUpdate {
  base?: Record<string, unknown> | null;
  save_key?: string | null;
  earlier_keys?: string[];
  default_status?: string | null;
  rating?: number | null;
  topic?: string | null;
  notes?: string | null;
  people?: string[] | null;
  project_id?: string | null;
  template_id?: string | null;
}

export interface SetupIn {
  password: string;
}

export interface SheetElsewhereOut {
  meeting_id: string;
  day: string;
  lines: number;
}

export interface SheetIn {
  passphrase: string;
}

export interface SheetLineOut {
  key: string;
  text: string;
  kind: "task" | "note" | "board" | "meeting" | "project" | "person";
  id: string;
  tag: string;
  gone: boolean;
  who: string;
  box: string;
  since: string | null;
  due: string | null;
  done_at: string | null;
}

export interface SheetNoteOut {
  id: string | null;
  title: string;
  state: "none" | "live" | "locked" | "trash";
  apart: boolean;
}

export interface SheetOut {
  title: string;
  kind: "one" | "team";
  meeting_id: string | null;
  start_at: string | null;
  day: string | null;
  person_id: string | null;
  people: SheetPersonOut[];
  note: SheetNoteOut;
  last_day: string | null;
  sections: SheetSectionOut[];
  draft_key: string;
  own: string;
  elsewhere: SheetElsewhereOut[];
  stood: SheetStoodOut[];
}

export interface SheetPersonOut {
  id: string;
  name: string;
}

export interface SheetSectionOut {
  key: string;
  title: string;
  lines: SheetLineOut[];
}

export interface SheetStoodOut {
  key: string;
  names: string[];
  lines: number;
}

export interface ShownBoard {
  id: string;
  deleted_at: string;
}

export interface SketchOut {
  items: (Record<string, unknown>)[];
}

export interface SketchesOut {
  templates: Record<string, (Record<string, unknown>)[]>;
}

export interface SkillIn {
  name: string;
  category?: string;
  description?: string;
  target_level?: number | null;
  level?: number | null;
  from_fact_id?: string | null;
}

export interface SkillOut {
  id: string;
  name: string;
  category: string;
  description: string;
  target_level: number | null;
  position: number;
  created_at: string;
  updated_at: string;
  skipped: string[];
}

export interface SkillPatch {
  base?: Record<string, unknown> | null;
  save_key?: string | null;
  earlier_keys?: string[];
  name?: string | null;
  category?: string | null;
  description?: string | null;
  target_level?: number | null;
  position?: number | null;
}

export interface SkillsEvidenceOut {
  fact: FactOut;
  document_title: string;
  origin: "user" | "suggestion";
}

export interface SkillsMatrixOut {
  categories: CategoryOut[];
  levels: Record<string, [string, string]>;
  candidates: FactOut[];
}

export interface SkillsRowOut {
  skill: SkillOut;
  level: number | null;
  previous: number | null;
  rated_at: string | null;
  gap: number | null;
  history: RatingOut[];
  evidence: SkillsEvidenceOut[];
  suggestion_count: number;
  goal_ids: string[];
}

export interface SlideIn {
  title?: string;
  notes?: string;
  box: Box;
  items: Item[];
}

export interface SnippetOut {
  source: "note" | "page";
  id: string;
  index: number;
  title: string;
  text: string;
  starred: boolean;
}

export interface SortIn {
  key: string;
  dir?: "asc" | "desc";
}

export interface SourceOut {
  number: number;
  item_id: string;
  text: string;
}

export interface SpaceOut {
  database: number;
  pictures: number;
  files: number;
  encrypted: number;
  documents: number;
  board_versions: number;
  backups: number;
  backup_count: number;
}

export interface SpanOut {
  start: string;
  end: string;
  minutes: number;
}

export interface SpeechInstallOut {
  state: "idle" | "installing" | "fetching" | "checking" | "failed";
  done: number;
  total: number;
  why: string;
}

export interface SpeechStatusOut {
  enabled: boolean;
  available: boolean;
  program: string;
  model: string;
  folder: string;
  engine: string;
  engines: string[];
  can_install: boolean;
  engine_installed: boolean;
  installed: boolean;
  install: SpeechInstallOut;
}

export interface SpeechTestOut {
  seconds: number;
}

export interface SpeechTextOut {
  text: string;
  missed: boolean;
}

export interface SprintComplete {
  rollover?: string;
  summary?: string;
  lessons?: string;
}

export interface SprintCompleteOut {
  sprint: SprintOut;
  next_sprint: SprintOut | null;
  rolled_over: number;
}

export interface SprintCreate {
  name?: string;
  goal?: string;
  start_date?: string | null;
  end_date?: string | null;
}

export interface SprintOut {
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

export type SprintStatus = "planned" | "active" | "completed";

export interface SprintSummaryOut {
  sprint: SprintOut;
  tasks: TaskOut[];
  committed_total: number;
  committed_done: number;
  stretch_total: number;
  stretch_done: number;
  committed_minutes: number;
  remaining_minutes: number;
  added_after_start: string[];
  removed_after_start: string[];
  burndown: BurndownPointOut[];
  days_total: number;
  days_elapsed: number;
  completion_rate: number;
}

export interface SprintTasksAdd {
  task_ids: string[];
  commitment?: string;
}

export interface SprintUpdate {
  base?: Record<string, unknown> | null;
  save_key?: string | null;
  earlier_keys?: string[];
  name?: string | null;
  goal?: string | null;
  start_date?: string | null;
  end_date?: string | null;
  review_summary?: string | null;
  review_lessons?: string | null;
}

export interface StagingLeftOut {
  path: string;
  why: string;
}

export interface StartFromIn {
  address: string;
  understood?: boolean;
  passphrase: string;
  open_anyway?: boolean;
}

export interface StepIn {
  kind: "day" | "task" | "note";
  title: string;
  day?: string | null;
  priority?: number | null;
  task_id?: string | null;
  body?: string;
  note_id?: string | null;
  position?: number | null;
  digest?: string | null;
  rev?: number | null;
  was?: string | null;
}

export interface StepLeft {
  title: string;
  why: string;
}

export interface StepOut {
  left: string;
  rate: string | null;
  behind: string | null;
  tasks_a_week: number | null;
}

export interface StorageKeptOut {
  folder: "note-files" | "boards";
  name: string;
  sealed: boolean;
  why: string[];
}

export interface StoredIn {
  folder: "note-files" | "boards";
  name: string;
  sealed?: boolean;
}

export interface SuggestIn {
  current: string;
  error?: string;
}

export interface SuggestionOut {
  fact: FactOut;
  document_title: string;
  score: number;
  shared: string[];
  similarity: number | null;
}

export interface SummaryOut {
  board_id: string;
  model: string;
  sources: SourceOut[];
  read: number;
  not_read: number;
  locked: number;
  shortened: number;
  title: string;
  points: PointOut[];
  dropped: DroppedOut[];
}

export interface SyncedFoldersOut {
  onedrive: OneDriveFolderOut[];
  risks: SyncedRiskOut[];
}

export interface SyncedRiskOut {
  title: string;
  service: string;
  message: string;
  steps: string[];
}

export interface TableRowOut {
  id: string;
  title: string;
  kind: NoteKind;
  home: NoteHome;
  project_id: string | null;
  area_id: string | null;
  locked: boolean;
  sealed: boolean;
  starred: boolean;
  updated_at: string;
  values: Record<string, boolean | number | string | null>;
  choices: Record<string, OptionOut>;
}

export interface TableSettings {
  mode?: "list" | "table";
  columns?: ColumnIn[] | null;
  sort?: SortIn | null;
  group?: string | null;
  filters?: FilterIn[];
}

export interface TaskBlockOut {
  start: string;
  end: string;
  minutes: number;
  task: TaskOut;
}

export interface TaskCountOut {
  total: number;
}

export interface TaskCreate {
  title: string;
  description?: string;
  notes?: string;
  status?: TaskStatus;
  priority?: number;
  estimate_minutes?: number | null;
  project_id?: string | null;
  goal_id?: string | null;
  area?: string | null;
  parent_id?: string | null;
  tags?: string[];
  due_date?: string | null;
  scheduled_date?: string | null;
  recurrence?: string | null;
  kind?: TaskKind;
  with_person_id?: string | null;
  position?: number | null;
  outline_position?: number | null;
}

export interface TaskItemIn {
  id: string;
  base?: string | null;
  title?: string | null;
  day?: string | null;
  minutes?: number | null;
}

export type TaskKind = "initiative" | "epic" | "story" | "task";

export interface TaskMove {
  status?: TaskStatus | null;
  scheduled_date?: string | null;
  unschedule?: boolean;
  position?: number | null;
}

export interface TaskOut {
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
  outline_position: number;
  created_at: string;
  updated_at: string;
  completed_at: string | null;
  sprint_id: string | null;
  commitment: "committed" | "stretch" | null;
  goal_id: string | null;
  deleted_at: string | null;
  timebox_start: string | null;
  repeat_anchor: string | null;
  kind: TaskKind;
  parent_kind: TaskKind | null;
  with_person_id: string | null;
  with_since: string | null;
}

export interface TaskRefOut {
  id: string;
  task_id: string;
  title: string;
  status: TaskStatus;
  scheduled_date: string | null;
  deleted_at: string | null;
}

export type TaskStatus = "backlog" | "planned" | "in_progress" | "blocked" | "done";

export interface TaskUpdate {
  base?: Record<string, unknown> | null;
  save_key?: string | null;
  earlier_keys?: string[];
  title?: string | null;
  description?: string | null;
  notes?: string | null;
  priority?: number | null;
  estimate_minutes?: number | null;
  actual_minutes?: number | null;
  project_id?: string | null;
  with_person_id?: string | null;
  with_since?: string | null;
  goal_id?: string | null;
  area?: string | null;
  parent_id?: string | null;
  tags?: string[] | null;
  due_date?: string | null;
  recurrence?: string | null;
  position?: number | null;
  outline_position?: number | null;
  status?: TaskStatus | null;
  scheduled_date?: string | null;
  unschedule?: boolean;
  timebox_start?: string | null;
  kind?: TaskKind | null;
}

export interface TasksEmptiedOut {
  removed: number;
  skipped: number;
}

export interface TasksOut {
  board_id: string;
  undo: string | null;
  repeated: boolean;
  tasks: MadeTask[];
  project_id: string | null;
  parent_id: string | null;
}

export interface TestIn {
  enabled: boolean;
  preset: string;
  base_url: string;
  model?: string;
  api_key_env?: string;
  reasoning_effort?: string;
  temperature: number;
  max_tokens: number;
  context_limit: number;
  timeout_seconds: number;
  embedding_model?: string;
  api_key?: string | null;
}

export interface TextIn {
  paras: Para[];
  size: number;
  bold?: boolean;
  color?: string | null;
  align?: "left" | "center" | "right";
  valign?: "top" | "middle" | "bottom";
  font?: "sans" | "serif" | "mono" | "hand";
  inset?: number;
  rtl?: boolean;
}

export interface TheirsIn {
  passphrase: string;
  open_anyway?: boolean;
}

export interface ThemeIn {
  name: string;
  item_ids: string[];
}

export interface ThemeOut {
  name: string;
  item_ids: string[];
}

export interface ThemesOut {
  board_id: string;
  model: string;
  sources: SourceOut[];
  read: number;
  not_read: number;
  locked: number;
  shortened: number;
  themes: ThemeOut[];
  ungrouped: string[];
}

export interface TidyItemOut {
  id: string;
  title: string;
  snippet: string;
  locked: boolean;
  tags: string[];
  suggestion: TidySuggestionOut;
}

export interface TidyOut {
  items: TidyItemOut[];
  total: number;
  model: boolean;
}

export interface TidySuggestionOut {
  home: string | null;
  project_id: string | null;
  area_id: string | null;
  label: string;
  why: string[];
  tags: string[];
}

export interface TimeboxApplyIn {
  items: ApplyItem[];
}

export interface TimeboxIn {
  day: string;
  start?: string | null;
}

export interface TimelineOut {
  day: string;
  window: SpanOut | null;
  meetings: MeetingBlockOut[];
  boxes: TaskBlockOut[];
  free: SpanOut[];
  unboxed: TaskOut[];
  free_minutes: number;
  default_minutes: number;
}

export interface TimezoneDetect {
  timezone: string;
}

export interface ToMindMapIn {
  key: string;
  note_id: string;
  x?: number | null;
  y?: number | null;
  levels?: number;
  headings_only?: boolean;
  allow_locked?: boolean;
}

export interface ToNoteIn {
  key: string;
  frame_id?: string | null;
  item_ids?: string[];
  title?: string | null;
  project_id?: string | null;
  tags?: string[];
  link_board?: boolean;
  allow_locked?: boolean;
}

export interface ToTasksIn {
  key: string;
  items: TaskItemIn[];
  project_id?: string | null;
  new_project?: string | null;
  parent_id?: string | null;
  new_parent?: NewParentIn | null;
  tags?: string[];
  allow_locked?: boolean;
}

export interface TodayOut {
  day: string;
  plan: DailyPlanOut;
  tasks: TaskOut[];
  overdue: TaskOut[];
  due_today_unscheduled: TaskOut[];
  due_elsewhere: TaskOut[];
  capacity: CapacityOut;
  journal: NoteOut | null;
  time: DayTimeOut | null;
  meetings: MeetingOut[];
}

export interface ToldIn {
  keys: string[];
}

export interface TouchedOut {
  kind: "task" | "note" | "board";
  id: string;
  title: string;
  at: string;
  what: "added" | "edited" | "done";
  locked: boolean;
}

export interface TrashEmptiedOut {
  removed: number;
  skipped: number;
}

export interface TrashPage {
  items: TaskOut[];
  roots: number;
  total: number;
  snapshot: string;
}

export interface TrashedPadOut {
  id: string;
  title: string;
  preview: string;
  deleted_at: string | null;
}

export interface TrendsOut {
  weeks: WeekStatOut[];
  by_project: ([string, number, number])[];
  by_topic: ([string, number, number])[];
  by_person: ([string, number, number])[];
}

export interface UndoOut {
  board_id: string;
  undone: number;
  kept: BoardOutcomesKeptOut[];
}

export interface UndoRecordOut {
  id: string;
  status: TaskStatus;
  scheduled_date: string | null;
  timebox_start: string | null;
  repeat_anchor: string | null;
  position: number;
  stamp: string;
}

export interface UndoTokenOut {
  undo: string;
}

export interface UnrenewIn {
  seen_due: string;
  due_on: string;
  month_day: number;
  renewed_on?: string | null;
}

export interface UnusedOut {
  folder: "note-files" | "boards";
  name: string;
  sealed: boolean;
  size: number;
  added: string;
}

export interface UpdateChangeOut {
  id: string;
  date: string;
  title: string;
}

export interface UpdateJobOut {
  status: string;
  id: string | null;
  steps: UpdateStepOut[];
  message: string | null;
  command: string | null;
  backup: string | null;
  from_build: string | null;
  to_build: string | null;
  output: string;
}

export interface UpdateRunIn {
  confirm: boolean;
  source?: string | null;
}

export interface UpdateStatusOut {
  running_build: string;
  running_date: string;
  folder_build: string;
  stale: boolean;
  checked_at: number | null;
  check_problem: string | null;
  folder: string;
  problem: string | null;
  changed_files: string[];
  source: string;
  new_source: boolean;
  new_count: number;
  changes: UpdateChangeOut[];
  notes: string[];
}

export interface UpdateStepOut {
  key: string;
  label: string;
  state: string;
}

export interface UseIn {
  values?: Record<string, string>;
  body?: string | null;
}

export interface UseOut {
  notes: number;
}

export interface ValidationError {
  loc: (string | number)[];
  msg: string;
  type: string;
  input: unknown;
  ctx: Record<string, unknown>;
}

export interface ValueOut {
  value: boolean | number | string | null;
}

export interface ValuePut {
  value: boolean | number | string | null;
  was: boolean | number | string | null;
  undo?: boolean;
  choice?: OptionIn | null;
}

export interface VersionName {
  name: string;
}

export interface VersionOut {
  version: number;
  body: string;
  source: VersionSource;
  model: string | null;
  prompt_template: string | null;
  note: string;
  created_at: string;
}

export type VersionSource = "original" | "edited" | "ai" | "used" | "restored";

export interface VersionsRemovedOut {
  removed: number;
}

export interface ViewIn {
  name: string;
  filter: FilterModel;
}

export interface ViewOut {
  id: string;
  name: string;
  filter: Record<string, unknown>;
  position: number;
}

export interface ViewUpdate {
  name?: string | null;
  filter?: FilterModel | null;
  position?: number | null;
}

export interface WeekCountOut {
  week: string;
  tasks: number;
  files: number;
  meetings: number;
  logged_minutes: number;
}

export interface WeekDayOut {
  day: string;
  tasks: TaskOut[];
  time: DayTimeOut;
  capacity_minutes: number;
  planned_minutes: number;
  meetings: MeetingOut[];
  due: TaskOut[];
}

export interface WeekOut {
  week_start: string;
  plan: WeeklyPlanOut;
  days: WeekDayOut[];
  sprint: SprintOut | null;
  sprint_backlog: TaskOut[];
}

export interface WeekReviewOut {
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
  objectives: WeeklyObjectiveOut[];
  missed_deadlines: TaskOut[];
}

export interface WeekRolledOut {
  moved: number;
  kept_times: number;
  cleared_times: number;
  past_due: number;
  spread: number;
  held: number;
  kept_routines: string[];
  target: "this_week" | "next_week";
  undo: UndoRecordOut[];
}

export interface WeekStatOut {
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

export interface WeeklyObjectiveOut {
  text: string;
  done?: boolean;
  emoji?: string | null;
}

export interface WeeklyPlanOut {
  week_start: string;
  objectives: WeeklyObjectiveOut[];
  notes: string;
  review_wins: string;
  review_lessons: string;
  review_risks: string;
  review_next_focus: string;
  review_completed_at: string | null;
}

export interface WeeklyPlanUpdate {
  base?: Record<string, unknown> | null;
  save_key?: string | null;
  earlier_keys?: string[];
  objectives?: WeeklyObjectiveOut[] | null;
  notes?: string | null;
  review_wins?: string | null;
  review_lessons?: string | null;
  review_risks?: string | null;
  review_next_focus?: string | null;
  complete_review?: boolean;
}

export interface WithoutEstimateOut {
  count: number;
}

export interface WorkedOnOut {
  kind: "note" | "board";
  id: string;
  title: string;
  locked: boolean;
}

export interface WorkflowScheduleOut {
  enabled: boolean;
  weekday: number;
  at_time: string;
  last_run_on: string | null;
}

export interface WorkflowsApplyIn {
  action_ids: string[];
}

export interface WorkflowsScheduleIn {
  enabled: boolean;
  weekday: number;
  at_time: string;
}

export interface WorkspaceSettingsOut {
  timezone: string;
  work_start: string;
  work_end: string;
  workdays: number[];
  buffer_percent: number;
  sprint_length_days: number;
  default_task_minutes: number;
  default_estimate_minutes: number;
  estimate_step_minutes: number;
  picture_text: boolean;
  ask_ai: boolean;
  speaking: boolean;
  speaking_language: string;
  speaking_engine: string;
  speaking_words: string;
  layouts: Record<string, unknown>;
  shortcuts: Record<string, string>;
  layouts_rev: string;
  work_minutes: number;
  timezone_confirmed: boolean;
}

export interface WorkspaceSettingsUpdate {
  timezone?: string | null;
  work_start?: string | null;
  work_end?: string | null;
  workdays?: number[] | null;
  buffer_percent?: number | null;
  sprint_length_days?: number | null;
  default_task_minutes?: number | null;
  default_estimate_minutes?: number | null;
  estimate_step_minutes?: number | null;
  picture_text?: boolean | null;
  ask_ai?: boolean | null;
  speaking?: boolean | null;
  speaking_language?: "auto" | "de" | "en" | null;
  speaking_engine?: "auto" | "parakeet" | "whisper" | null;
  speaking_words?: string | null;
  layouts?: Record<string, unknown> | null;
  shortcuts?: Record<string, string> | null;
  shortcut_changes?: Record<string, string | null> | null;
  expected_layouts_rev?: string | null;
}
