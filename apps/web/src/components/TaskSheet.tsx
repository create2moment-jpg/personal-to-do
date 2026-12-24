import { saveInTurn, useGiveBack } from "../lib/saveInTurn";
import { tryUndo } from "../lib/tryUndo";
import { sanitizeStep, stepEstimate } from "../lib/estimate";
import { continueList, parseBullets, toggleBullet } from "../lib/bullets";
import { useQueries, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  AlarmClock,
  AlertTriangle,
  CalendarClock,
  CalendarRange,
  ChevronUp,
  Clock,
  Flag,
  FolderKanban,
  Hash,
  Hourglass,
  Layers,
  Link2Off,
  Minus,
  Lock,
  NotebookPen,
  MapPin,
  Search,
  Plus,
  Repeat,
  Rocket,
  Target,
  Trash2,
  UserRound,
  X,
} from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import { api } from "../lib/api";
import { useKeptField } from "../lib/useKeptField";
import { useUi } from "../lib/ui-store";
import { askTaskLine } from "./editor/reveal";
import { invalidateTasks, keys, useDebounced, useMoveTask, useSettings, useSprints, usePeople, useTask, useTasks, useTrails, useUpdateTask } from "../lib/queries";
import { allowedParents, canNest, childKindOf, kindUnder, KINDS, KIND_META } from "../lib/roadmap";
import { STATUS_LABEL, type Task, type TaskKind, type TaskStatus } from "../lib/types";
import { friendlyDate, isoDay, relativeTime, workspaceMinutes } from "../lib/util";
import { periodLabel } from "../views/GoalsView";
import { DurationInput } from "./DurationPicker";
import { ProjectOptions } from "./ProjectOptions";
import { RepeatPicker } from "./RepeatPicker";
import { DateField } from "./DateField";
import { TimeField } from "./TimeField";
import { Sheet, StatusDot } from "./primitives";
import { KindBadge } from "./RoadmapParts";
import "../styles/planning.css";
import { errorText } from "../lib/errors";

const STATUSES = Object.keys(STATUS_LABEL) as TaskStatus[];

export function TaskSheet({ taskId, onClose, onOpenTask }: { taskId: string | null; onClose: () => void; onOpenTask: (id: string) => void }) {
  return (
    <Sheet open={taskId !== null} onClose={onClose} label="Task details">
      {taskId && <TaskSheetBody key={taskId} taskId={taskId} onClose={onClose} onOpenTask={onOpenTask} />}
    </Sheet>
  );
}

function TaskSheetBody({ taskId, onClose, onOpenTask }: { taskId: string; onClose: () => void; onOpenTask: (id: string) => void }) {
  const { data: task } = useTask(taskId);
  if (!task) return <div className="sheet-body faint">Loading…</div>;
  return <TaskSheetContent key={task.id} task={task} onClose={onClose} onOpenTask={onOpenTask} />;
}

function TaskSheetContent({ task, onClose, onOpenTask }: { task: Task; onClose: () => void; onOpenTask: (id: string) => void }) {
  const qc = useQueryClient();
  const taskId = task.id;
  const { data: subtasks = [] } = useTasks({ parent_id: taskId });
  const { data: goals = [] } = useQuery({ queryKey: ["goals", "flat"], queryFn: api.goalsFlat });
  const { data: sprints = [] } = useSprints();
  const update = useUpdateTask();
  const move = useMoveTask();
  const [newSub, setNewSub] = useState("");
  const giveBack = useGiveBack(newSub, setNewSub);
  const titleRef = useRef<HTMLTextAreaElement | null>(null);

  // Title, area and tags save a moment after you stop typing, like the description (see TaskTextFields).
  const titleField = useKeptField("task.title", task.id, task.title, { required: true });
  const areaField = useKeptField("task.area", task.id, task.area ?? "");
  const tagsField = useKeptField("task.tags", task.id, task.tags.join(" "));
  const title = titleField.value;

  // The cursor goes to the title (unless focus already went to a field).
  useEffect(() => {
    const a = document.activeElement;
    if (!a || a === document.body || (a instanceof HTMLElement && a.classList.contains("sheet"))) titleRef.current?.focus({ preventScroll: true });
  }, []);

  const { data: wsSettings } = useSettings();
  const estStep = sanitizeStep(wsSettings?.estimate_step_minutes);
  const save = (changes: Partial<Task>) => update.mutate({ id: task.id, changes });
  /** Re-plan onto the deadline day (never a day that has gone); a start time stays when it still fits. */
  const planOnDueDay = (t: Task) => {
    const day = t.due_date!;
    const prevDay = t.scheduled_date;
    const prevStart = t.timebox_start;
    const startFits = !!prevStart && (day > isoDay() || prevStart > `${String(Math.floor(workspaceMinutes() / 60)).padStart(2, "0")}:${String(workspaceMinutes() % 60).padStart(2, "0")}`);
    const done = (moved: Task) => {
      qc.setQueryData<Task>(keys.task(moved.id), moved);
      invalidateTasks(qc);
      toast.success(`Planned for ${friendlyDate(day)}`, {
        description: prevStart && !startFits ? `Its ${prevStart} start was cleared.` : undefined,
        action: {
          label: "Undo",
          onClick: () =>
            tryUndo(() => api
              .updateTask(t.id, prevStart ? { scheduled_date: prevDay!, timebox_start: prevStart } : { scheduled_date: prevDay! })
              .then((u) => (qc.setQueryData<Task>(keys.task(u.id), u), invalidateTasks(qc)))),
        },
      });
    };
    const req = startFits ? api.timebox(t.id, day, prevStart) : api.moveTask(t.id, { scheduled_date: day });
    void req.then(done, (err) => toast.error(errorText(err)));
  };

  return (
    <>
      <div className="sheet-head">
        {task.parent_id && (
          <button className="btn sm ghost" onClick={() => onOpenTask(task.parent_id!)}>
            <ChevronUp /> Parent
          </button>
        )}
        <span className="faint" style={{ fontSize: "0.8571rem" }}>
          Updated {relativeTime(task.updated_at)}
        </span>
        <div style={{ marginLeft: "auto", display: "flex", gap: 4 }}>
          <button
            className="btn icon ghost danger"
            aria-label="Delete task"
            title="Delete task"
            onClick={async () => {
              await api.deleteTask(task.id);
              onClose(); // close first: the panel must not re-fetch a task that is now in the trash
              qc.removeQueries({ queryKey: keys.task(task.id) });
              qc.removeQueries({ queryKey: ["task-deps", task.id] });
              qc.removeQueries({ queryKey: ["task-dependents", task.id] });
              invalidateTasks(qc);
              void qc.invalidateQueries({ queryKey: ["trash"] });
              toast(`Moved “${task.title}”${subtasks.length ? " and its subtasks" : ""} to the trash`, {
                description: "Kept in the trash until you empty it — restore it from Backlog → Recently deleted.",
                action: {
                  label: "Undo",
                  onClick: () =>
                    tryUndo(() =>
                      api.restoreTask(task.id).then(() => {
                        invalidateTasks(qc);
                        void qc.invalidateQueries({ queryKey: ["trash"] });
                      }),
                    ),
                },
              });
            }}
          >
            <Trash2 />
          </button>
          <button className="btn icon ghost" aria-label="Close" onClick={onClose}>
            <X />
          </button>
        </div>
      </div>

      <div className="sheet-body">
        <TaskTrail task={task} onOpenTask={onOpenTask} />
        <textarea
          ref={(el) => {
            titleRef.current = el;
            titleField.ref(el);
          }}
          data-autofocus
          className="sheet-title"
          rows={Math.min(4, Math.ceil(title.length / 38) || 1)}
          value={title}
          aria-label="Title"
          onChange={(e) => titleField.change(e.target.value.replace(/\n/g, ""))}
          onBlur={() => void titleField.flush()}
          onKeyDown={(e) => e.key === "Enter" && (e.preventDefault(), titleRef.current?.blur())}
        />

        <div className="status-picker" style={{ marginTop: 14 }}>
          {STATUSES.map((s) => (
            <button
              key={s}
              aria-pressed={task.status === s}
              onClick={() =>
                move.mutate({ id: task.id, status: s }, { onSuccess: (t) => qc.setQueryData<Task>(keys.task(t.id), t) })
              }
            >
              <StatusDot status={s} /> {STATUS_LABEL[s]}
            </button>
          ))}
        </div>

        <div className="props">
          <Label icon={Layers} text="Level" />
          <select className="select" value={task.kind} aria-label="Level" onChange={(e) => save({ kind: e.target.value as TaskKind })}>
            {KINDS.map((k) => (
              <option key={k} value={k} disabled={!canNest(k, task.parent_kind ?? null)}>
                {KIND_META[k].label}
              </option>
            ))}
          </select>

          {allowedParents(task.kind).length > 0 && (
            <>
              <Label icon={ChevronUp} text="Parent" />
              <ParentPicker task={task} onPick={(parent_id, kind) => save({ parent_id, kind })} />
            </>
          )}

          <Label icon={Flag} text="Priority" />
          <select className="select" value={task.priority} onChange={(e) => save({ priority: Number(e.target.value) })}>
            <option value={1}>P1 · Urgent</option>
            <option value={2}>P2 · High</option>
            <option value={3}>P3 · Medium</option>
            <option value={4}>P4 · None</option>
          </select>

          <Label icon={CalendarClock} text="Scheduled" />
          <DateField
            label="Scheduled date"
            value={task.scheduled_date}
            onCommit={(v) =>
              move.mutate(v ? { id: task.id, scheduled_date: v } : { id: task.id, unschedule: true }, { onSuccess: (t) => qc.setQueryData<Task>(keys.task(t.id), t) })
            }
          />

          {task.scheduled_date && task.status !== "done" && (
            <>
              <Label icon={CalendarRange} text="Start time" />
              <div style={{ display: "flex", gap: 6, alignItems: "center" }}>
                <TimeField
                  label="Start time (timebox)"
                  value={task.timebox_start ?? ""}
                  onChange={async (v) => {
                    try {
                      const t = await api.timebox(task.id, task.scheduled_date!, v || null);
                      qc.setQueryData<Task>(keys.task(t.id), t);
                      invalidateTasks(qc);
                    } catch (err) {
                      toast.error(errorText(err));
                    }
                  }}
                />
                {task.timebox_start && (
                  <button className="btn sm ghost" onClick={() => void api.timebox(task.id, task.scheduled_date!, null).then((t) => (qc.setQueryData<Task>(keys.task(t.id), t), invalidateTasks(qc)), (err) => toast.error(errorText(err)))}>
                    Clear
                  </button>
                )}
              </div>
            </>
          )}

          <Label icon={AlarmClock} text="Due" />
          <DateField label="Due date" value={task.due_date} onCommit={(v) => save({ due_date: v })} />
          {task.status !== "done" && task.scheduled_date && task.due_date && task.scheduled_date > task.due_date && (
            <div className="plan-warning" role="status" style={{ gridColumn: "1 / -1" }}>
              <AlertTriangle aria-hidden /> Planned after its deadline ({friendlyDate(task.due_date)}).{" "}
              {task.due_date < isoDay() ? (
                <span>That day has passed: move the deadline, or keep the plan.</span>
              ) : (
                <button className="btn sm ghost" onClick={() => planOnDueDay(task)}>
                  Plan {friendlyDate(task.due_date)} instead
                </button>
              )}
            </div>
          )}

          <Label icon={Clock} text="Estimate" />
          <div className="sheet-est">
            <DurationInput label="Estimate" value={task.estimate_minutes} onSave={(m) => save({ estimate_minutes: m })} />
            <button type="button" className="btn icon sm" aria-label={`Decrease the estimate by ${estStep} minutes`} title={`−${estStep} min`} onClick={() => save({ estimate_minutes: stepEstimate(task.estimate_minutes, -1, estStep) })}>
              <Minus />
            </button>
            <button type="button" className="btn icon sm" aria-label={`Increase the estimate by ${estStep} minutes`} title={`+${estStep} min`} onClick={() => save({ estimate_minutes: stepEstimate(task.estimate_minutes, 1, estStep) })}>
              <Plus />
            </button>
          </div>

          <Label icon={Hourglass} text="Time spent" />
          <DurationInput label="Time spent" placeholder="e.g. 25, 1h10" value={task.actual_minutes || null} onSave={(m) => save({ actual_minutes: m ?? 0 })} />

          <Label icon={FolderKanban} text="Project" />
          <select className="select" value={task.project_id ?? ""} onChange={(e) => save({ project_id: e.target.value || null })}>
            <option value="">No project</option>
            <ProjectOptions only={task.project_id} />
          </select>

          <Label icon={UserRound} text="With" />
          <WithField task={task} onPick={(with_person_id) => save({ with_person_id })} />

          <Label icon={Target} text="Goal" />
          <select className="select" value={task.goal_id ?? ""} aria-label="Goal" onChange={(e) => save({ goal_id: e.target.value || null })}>
            <option value="">No goal</option>
            {goals
              .filter((g) => g.status === "active" || g.id === task.goal_id)
              .map((g) => (
                <option key={g.id} value={g.id}>
                  {g.emoji ? `${g.emoji} ` : ""}
                  {g.title} · {periodLabel(g.period)}
                </option>
              ))}
          </select>

          <Label icon={Rocket} text="Sprint" />
          <select
            className="select"
            value={task.sprint_id ? `${task.sprint_id}|${task.commitment ?? "committed"}` : ""}
            aria-label="Sprint"
            onChange={async (e) => {
              const v = e.target.value;
              if (!v) await api.removeFromSprint(task.id);
              else {
                const [sid, c] = v.split("|") as [string, "committed" | "stretch"];
                await api.addToSprint(sid, [task.id], c);
              }
              invalidateTasks(qc);
            }}
          >
            <option value="">Not in a sprint</option>
            {sprints
              .filter((s) => s.status !== "completed" || s.id === task.sprint_id)
              .flatMap((s) => [
                <option key={`${s.id}c`} value={`${s.id}|committed`}>
                  {s.name} · committed
                </option>,
                <option key={`${s.id}s`} value={`${s.id}|stretch`}>
                  {s.name} · stretch
                </option>,
              ])}
          </select>

          <Label icon={MapPin} text="Area" />
          <input className="input" placeholder="e.g. Work, Home" aria-label="Area" ref={areaField.ref} value={areaField.value} onChange={(e) => areaField.change(e.target.value)} onBlur={() => void areaField.flush()} />

          <Label icon={Hash} text="Tags" />
          <input className="input" placeholder="space separated" aria-label="Tags" ref={tagsField.ref} value={tagsField.value} onChange={(e) => tagsField.change(e.target.value)} onBlur={() => void tagsField.flush()} />

          <Label icon={Repeat} text="Repeats" top />
          <RepeatPicker
            key={`repeat-${task.id}`}
            value={task.recurrence}
            anchorDay={task.scheduled_date ? (new Date(`${task.scheduled_date}T12:00:00Z`).getUTCDay() + 6) % 7 : null}
            onChange={(rule) => save({ recurrence: rule })}
          />
          {task.recurrence && task.repeat_anchor && task.status !== "done" && (
            <div className="plan-anchor" style={{ gridColumn: "2" }}>
              Counts from {friendlyDate(task.repeat_anchor)}: the next one follows the rule from that day, wherever you plan this one.
            </div>
          )}
        </div>

        <TaskTextFields key={task.id} task={task} />

        <FromNotes taskId={task.id} onClose={onClose} />

        <Dependencies task={task} onOpenTask={onOpenTask} />

        <div className="section-label" style={{ margin: "22px 0 4px", display: "flex", justifyContent: "space-between" }}>
          <span>{task.kind === "task" ? "Subtasks" : `${task.kind === "initiative" ? "Epics" : task.kind === "epic" ? "Stories" : "Tasks"} below`}</span>
          <span>
            {subtasks.filter((s) => s.status === "done").length}/{subtasks.length}
          </span>
        </div>
        <div className="subtasks">
          {subtasks.map((s) => (
            <div key={s.id} className={s.status === "done" ? "subtask done" : "subtask"}>
              <input
                type="checkbox"
                className="check"
                checked={s.status === "done"}
                aria-label={`Toggle ${s.title}`}
                onChange={() => move.mutate({ id: s.id, status: s.status === "done" ? "planned" : "done" })}
              />
              <span onClick={() => onOpenTask(s.id)}>{s.title}</span>
            </div>
          ))}
          <div className="add-row">
            <Plus />
            <input
              value={newSub}
              placeholder={`Add ${KIND_META[task.kind].addChild.toLowerCase()}`}
              onChange={(e) => setNewSub(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter" && !e.nativeEvent.isComposing && newSub.trim()) {
                  const typed = newSub;
                  setNewSub(""); // at once, so what is typed next is never wiped by the save finishing
                  const child = { title: typed.trim(), parent_id: task.id, kind: childKindOf(task.kind), ...(task.project_id ? { project_id: task.project_id } : {}) };
                  void saveInTurn({ lane: `sub:${task.id}`, text: typed, putBack: giveBack(typed), save: () => api.createTask(child).then(() => void invalidateTasks(qc)) });
                }
              }}
            />
          </div>
        </div>
      </div>
      <div className="sheet-foot">
        <span>Created {new Date(task.created_at).toLocaleDateString(undefined, { dateStyle: "medium" })}</span>
        {task.completed_at && <span>Completed {relativeTime(task.completed_at)}</span>}
      </div>
    </>
  );
}

/** Who the task is with, and since when. It stays the owner's task. */
function WithField({ task, onPick }: { task: Task; onPick: (id: string | null) => void }) {
  const { data: people = [] } = usePeople();
  return (
    <div className="sheet-with">
      <select className="select" aria-label="With" value={task.with_person_id ?? ""} onChange={(e) => onPick(e.target.value || null)}>
        <option value="">Nobody</option>
        {people.map((p) => (
          <option key={p.id} value={p.id}>
            {p.name}
          </option>
        ))}
      </select>
      {task.with_person_id && task.with_since && <span className="faint">Since {friendlyDate(isoDay(new Date(task.with_since)))}</span>}
    </div>
  );
}

/** The lines of notes this task is tied to (B-120), each with the way back. */
function FromNotes({ taskId, onClose }: { taskId: string; onClose: () => void }) {
  const ui = useUi();
  // words of a note: never from memory, the note may have been locked since
  const { data, isFetchedAfterMount } = useQuery({ queryKey: ["task-notes", taskId], queryFn: () => api.taskNotes(taskId), staleTime: 0, refetchInterval: 10_000 });
  if (!isFetchedAfterMount || !data?.length) return null;
  return (
    <div className="from-notes">
      {data.map((n) => (
        <button
          key={n.note_id}
          className="btn sm ghost"
          title="Open the note at this line"
          onClick={() => {
            onClose();
            ui.navigate("notes", n.note_id);
            askTaskLine(n.note_id, n.link_id);
          }}
        >
          <NotebookPen aria-hidden="true" />
          <span>
            From note: <b>{n.title}</b>
            {n.line && <span className="faint">, {n.line}</span>}
          </span>
        </button>
      ))}
    </div>
  );
}

/**
 * Description and notes save a moment after you stop typing, when you leave the field, and when the
 * panel closes or the page is hidden or unloaded, so typed text is never lost.
 */
function TaskTextFields({ task }: { task: Task }) {
  const description = useKeptField("task.description", task.id, task.description);
  const notes = useKeptField("task.notes", task.id, task.notes);
  const text = { description: description.value, notes: notes.value };
  return (
    <>
      <div className="section-label" style={{ margin: "18px 0 8px" }}>
        Description
      </div>
      <textarea
        className="textarea"
        rows={4}
        placeholder="Context, acceptance criteria, links…"
        aria-label="Description"
        ref={description.ref}
        value={text.description}
        onChange={(e) => description.change(e.target.value)}
        onKeyDown={(e) => {
          // Enter on a bullet line continues the list ("- " alone ends it); everything else types as usual
          if (e.key !== "Enter" || e.shiftKey || e.altKey || e.ctrlKey || e.metaKey || e.nativeEvent.isComposing) return;
          const el = e.currentTarget;
          if (el.selectionStart !== el.selectionEnd) return;
          const r = continueList(el.value, el.selectionStart);
          if (!r) return;
          e.preventDefault();
          description.change(r.value);
          requestAnimationFrame(() => el.setSelectionRange(r.caret, r.caret));
        }}
        onBlur={() => void description.flush()}
      />
      {parseBullets(text.description).some((b) => b.checked !== null) && (
        <ul className="sheet-checklist" aria-label="Checklist">
          {parseBullets(text.description)
            .filter((b) => b.checked !== null)
            .map((b) => (
              <li key={b.line}>
                <label>
                  <input type="checkbox" checked={!!b.checked} onChange={() => description.change(toggleBullet(text.description, b.line))} /> <span style={b.checked ? { textDecoration: "line-through", opacity: 0.7 } : undefined}>{b.text}</span>
                </label>
              </li>
            ))}
        </ul>
      )}
      <div className="section-label" style={{ margin: "18px 0 8px" }}>
        Notes & evidence
      </div>
      <textarea
        className="textarea"
        rows={3}
        placeholder="What happened, outcomes, links to evidence…"
        aria-label="Notes"
        ref={notes.ref}
        value={text.notes}
        onChange={(e) => notes.change(e.target.value)}
        onBlur={() => void notes.flush()}
      />
    </>
  );
}

/** Initiative › Epic › Story above the title: where this item sits, each level one click away. */
function TaskTrail({ task, onOpenTask }: { task: Task; onOpenTask: (id: string) => void }) {
  const { data } = useTrails();
  const trail = data?.[task.id];
  if (!trail?.length) return null;
  return (
    <nav className="sheet-trail" aria-label="Where this sits">
      {trail.map((c, i) => (
        <span key={c.id} style={{ display: "contents" }}>
          {i > 0 && (
            <span className="sep" aria-hidden>
              ›
            </span>
          )}
          <button type="button" title={`${KIND_META[c.kind].label}: ${c.title}`} onClick={() => onOpenTask(c.id)}>
            <KindBadge kind={c.kind} iconOnly />
            <span className="t">{c.title}</span>
          </button>
        </span>
      ))}
    </nav>
  );
}

/** The item this one sits under: shown by name, changed by searching the items it may sit under. */
function ParentPicker({ task, onPick }: { task: Task; onPick: (parentId: string | null, kind: TaskKind) => void }) {
  const [open, setOpen] = useState(false);
  const [q, setQ] = useState("");
  const term = useDebounced(q.trim(), 200);
  const { data: parent } = useQuery({ queryKey: keys.task(task.parent_id ?? "none"), queryFn: () => api.task(task.parent_id!), enabled: !!task.parent_id });
  const { data: trails } = useTrails();
  const { data: found = [] } = useQuery({
    queryKey: ["task-parent-search", task.kind, term],
    queryFn: () => api.tasks({ kind: allowedParents(task.kind), ...(term ? { q: term } : {}), order: "newest", limit: 14 }),
    enabled: open,
  });
  const options = found.filter((t) => t.id !== task.id && t.id !== task.parent_id && !(trails?.[t.id] ?? []).some((c) => c.id === task.id));
  return (
    <div className="parent-picker">
      <div className="current">
        {task.parent_id ? (
          <>
            {parent && <KindBadge kind={parent.kind} iconOnly />}
            <span className="name" title={parent?.title}>
              {parent?.title ?? "…"}
            </span>
          </>
        ) : (
          <span className="faint">None: at the top level</span>
        )}
        <button type="button" className="btn sm" aria-expanded={open} onClick={() => setOpen((o) => !o)}>
          {open ? "Close" : task.parent_id ? "Change" : "Choose"}
        </button>
        {task.parent_id && (
          <button type="button" className="btn sm ghost" onClick={() => (onPick(null, task.kind), setOpen(false))}>
            Remove
          </button>
        )}
      </div>
      {open && (
        <>
          <input className="input" autoFocus placeholder={`Search ${allowedParents(task.kind).map((k) => KIND_META[k].plural.toLowerCase()).join(", ") || "items"}`} aria-label="Search for a parent" value={q} onChange={(e) => setQ(e.target.value)} />
          <ul className="parent-results" aria-label="Possible parents">
            {options.map((t) => (
              <li key={t.id}>
                <button
                  type="button"
                  onClick={() => {
                    onPick(t.id, kindUnder(task.kind, t.kind));
                    setOpen(false);
                    setQ("");
                  }}
                >
                  <KindBadge kind={t.kind} iconOnly /> <span>{t.title}</span>
                </button>
              </li>
            ))}
            {options.length === 0 && <li className="faint" style={{ padding: "0.4286rem 0.5rem" }}>{term ? `No match for “${term}”.` : "Nothing to pick yet."}</li>}
          </ul>
        </>
      )}
    </div>
  );
}

function Label({ icon: Icon, text, top }: { icon: typeof Flag; text: string; top?: boolean }) {
  return (
    <div className="p-label" style={top ? { alignSelf: "start" } : undefined}>
      <Icon /> {text}
    </div>
  );
}

const OPEN_STATUSES: TaskStatus[] = ["backlog", "planned", "in_progress", "blocked"];

/** "Blocked by" — tasks that must be finished before this one can be completed. */
function Dependencies({ task, onOpenTask }: { task: Task; onOpenTask: (id: string) => void }) {
  const qc = useQueryClient();
  const { data: ids = [] } = useQuery({ queryKey: ["task-deps", task.id], queryFn: () => api.dependencies(task.id) });
  const deps = useQueries({ queries: ids.map((id) => ({ queryKey: keys.task(id), queryFn: () => api.task(id) })) });
  const [q, setQ] = useState("");
  const term = useDebounced(q.trim(), 200);
  const { data: found = [] } = useQuery({
    queryKey: ["task-deps-search", term],
    queryFn: () => api.tasks({ q: term, status: OPEN_STATUSES, top_level: true, limit: 8 }),
    enabled: term.length > 0,
  });
  const { data: waiting = [] } = useQuery({ queryKey: ["task-dependents", task.id], queryFn: () => api.dependents(task.id) });
  // Tasks that already wait on this one would make a loop: offer them greyed out, not as a choice.
  const candidates = found.filter((t) => t.id !== task.id && !ids.includes(t.id) && !waiting.includes(t.id));
  const looped = found.filter((t) => waiting.includes(t.id));
  const loaded = deps.map((d) => d.data).filter((t): t is Task => !!t);
  const open = loaded.filter((t) => t.status !== "done" && !t.deleted_at);

  const refresh = () => {
    void qc.invalidateQueries({ queryKey: ["task-deps", task.id] });
    void qc.invalidateQueries({ queryKey: ["task-dependents"] });
    void qc.invalidateQueries({ queryKey: ["blocked-ids"] });
  };
  const add = async (other: Task) => {
    try {
      await api.addDependency(task.id, other.id);
      setQ("");
      refresh();
    } catch (e) {
      toast.error(errorText(e));
    }
  };
  const remove = async (other: Task) => {
    try {
      await api.removeDependency(task.id, other.id);
      refresh();
    } catch (e) {
      toast.error(errorText(e));
    }
  };

  return (
    <section className="deps" aria-label="Dependencies">
      <div className="section-label" style={{ margin: "22px 0 6px", display: "flex", justifyContent: "space-between" }}>
        <span>Blocked by</span>
        {loaded.length > 0 && (
          <span>
            {loaded.length - open.length}/{loaded.length} done
          </span>
        )}
      </div>
      {open.length > 0 && task.status !== "done" && (
        <div className="dep-banner" role="status">
          <Lock /> Blocked — finish {open.length === 1 ? "this task" : `these ${open.length} tasks`} first. It can’t be completed until then.
        </div>
      )}
      <ul className="dep-list">
        {loaded.map((t) => (
          <li key={t.id} className={t.status === "done" ? "dep done" : "dep"}>
            <StatusDot status={t.status} />
            <button className="link-btn dep-title" onClick={() => onOpenTask(t.id)}>
              {t.title}
            </button>
            <span className="faint">{STATUS_LABEL[t.status]}</span>
            <button className="btn icon sm ghost" aria-label={`Remove dependency ${t.title}`} title="No longer blocked by this" onClick={() => void remove(t)}>
              <Link2Off />
            </button>
          </li>
        ))}
      </ul>
      <div className="dep-add">
        <Search />
        <input value={q} placeholder="Add a blocker — search tasks" aria-label="Add a blocking task" onChange={(e) => setQ(e.target.value)} />
      </div>
      {term && (
        <ul className="dep-results" aria-label="Matching tasks">
          {candidates.map((t) => (
            <li key={t.id}>
              <button className="dep-result" onClick={() => void add(t)}>
                <StatusDot status={t.status} /> {t.kind !== "task" && <KindBadge kind={t.kind} iconOnly />} {t.title}
              </button>
            </li>
          ))}
          {looped.map((t) => (
            <li key={t.id}>
              <button className="dep-result" disabled title="It already waits on this task" aria-label={`${t.title} (would create a loop)`}>
                <StatusDot status={t.status} /> {t.title} <span className="faint">· would create a loop</span>
              </button>
            </li>
          ))}
          {candidates.length === 0 && looped.length === 0 && <li className="faint dep-none">No other open task matches “{term}”.</li>}
        </ul>
      )}
    </section>
  );
}
