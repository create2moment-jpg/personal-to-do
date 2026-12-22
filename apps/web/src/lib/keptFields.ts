/**
 * The inline fields that save themselves (a task's title, a sprint goal, a review...), on top of fieldSaver.ts.
 *
 * A field's saver lives here, not in its component: leaving the page, closing a panel or opening it again goes on
 * with the same saver, so saves of one field arrive in the order typed. What the server has not confirmed is kept in
 * this browser and sent again, also after a reload (`resumeKept`). Before sending, the server's text is read: when
 * another window changed it meanwhile, it is not overwritten (both texts are kept, or the person is asked).
 *
 * None of these fields can be locked. Text of a locked thing must never be given to this module.
 */
import { toast } from "sonner";
import { api } from "./api";
import { FieldSaver, type FieldStore, readPending } from "./fieldSaver";
import { invalidateTasks, keys, queryClient } from "./queries";
import type { Task, WeeklyObjective } from "./types";
import { registerUnsaved } from "./unsaved";

interface Kind {
  label: string;
  /** The text the server has now. */
  read: (id: string) => Promise<string>;
  write: (id: string, value: string, keepalive: boolean) => Promise<unknown>;
  /** One line of text: a changed server text is asked about instead of putting both into the field. */
  oneLine?: boolean;
  /** How the server stores it, for comparing. */
  same?: (value: string) => string;
  /** How it reads in a question. */
  show?: (value: string) => string;
}

function found<T>(x: T | undefined): T {
  if (x === undefined) throw Object.assign(new Error("it no longer exists"), { status: 404 });
  return x;
}

const again = (...queryKey: string[]) => void queryClient.invalidateQueries({ queryKey });

export const tagList = (v: string) => v.split(/[\s,]+/).filter(Boolean);

function taskKind(label: string, field: "title" | "area" | "tags" | "description" | "notes", oneLine: boolean): Kind {
  return {
    label,
    oneLine,
    read: async (id) => {
      const t = await api.task(id);
      return field === "tags" ? t.tags.join(" ") : (t[field] ?? "");
    },
    write: async (id, v, keepalive) => {
      const changes: Partial<Task> = field === "tags" ? { tags: tagList(v) } : field === "area" ? { area: v.trim() || null } : { [field]: v };
      // keepalive lets the request finish when the page is being closed (the browser caps it at 64 KB)
      const saved = await api.updateTask(id, changes, keepalive && v.length < 60_000);
      queryClient.setQueryData<Task>(keys.task(id), saved);
      invalidateTasks(queryClient);
    },
    same: field === "tags" ? (v) => [...new Set(tagList(v).map((t) => t.replace(/^#+/, "").toLowerCase()))].join(" ") : undefined,
  };
}

const objectiveList = (v: string): WeeklyObjective[] => JSON.parse(v || "[]") as WeeklyObjective[];
/** The same text for the same objectives, however they were written down. */
export const objectivesText = (list: WeeklyObjective[]) =>
  JSON.stringify(list.filter((o) => o.text.trim()).map((o) => Object.fromEntries(Object.entries(o).filter(([, x]) => x !== null && x !== undefined && x !== "").sort(([a], [b]) => a.localeCompare(b)))));

function dayReview(label: string, field: "wins" | "learning" | "unfinished" | "blockers" | "tomorrow_first_task"): Kind {
  return {
    label,
    read: async (day) => (await api.today(day)).plan.review[field] ?? "",
    write: async (day, v) => {
      await api.saveReview(day, { [field]: v });
      again("today");
    },
  };
}

function weekReview(label: string, field: "review_wins" | "review_lessons" | "review_risks" | "review_next_focus"): Kind {
  return {
    label,
    read: async (day) => (await api.week(day)).plan[field] ?? "",
    write: async (day, v) => {
      await api.updateWeek(day, { [field]: v });
      again("week");
    },
  };
}

export const KINDS = {
  "task.title": taskKind("Task title", "title", true),
  "task.area": taskKind("Task area", "area", true),
  "task.tags": taskKind("Task tags", "tags", true),
  "task.description": taskKind("Description", "description", false),
  "task.notes": taskKind("Notes", "notes", false),
  "day.objective": {
    label: "Daily objective",
    oneLine: true,
    read: async (day) => (await api.today(day)).plan.objective ?? "",
    write: async (day, v) => {
      await api.updateDay(day, { objective: v });
      again("today");
    },
  },
  "day.wins": dayReview("Wins", "wins"),
  "day.learning": dayReview("What I learned", "learning"),
  "day.unfinished": dayReview("Unfinished", "unfinished"),
  "day.blockers": dayReview("Blockers", "blockers"),
  "day.tomorrow_first_task": dayReview("Tomorrow’s first task", "tomorrow_first_task"),
  "week.objectives": {
    label: "Weekly objectives",
    oneLine: true,
    read: async (day) => objectivesText((await api.week(day)).plan.objectives),
    write: async (day, v) => {
      await api.updateWeek(day, { objectives: objectiveList(v) });
      again("week");
    },
    show: (v) => objectiveList(v).map((o) => o.text).join(" · "),
  },
  "week.review_wins": weekReview("Wins", "review_wins"),
  "week.review_lessons": weekReview("Lessons", "review_lessons"),
  "week.review_risks": weekReview("Risks and blockers", "review_risks"),
  "week.review_next_focus": weekReview("Next week’s focus", "review_next_focus"),
  "sprint.goal": {
    label: "Sprint goal",
    oneLine: true,
    read: async (id) => found((await api.sprints()).find((s) => s.id === id)).goal,
    write: async (id, v) => {
      await api.updateSprint(id, { goal: v });
      again("sprints");
    },
  },
  "sprint.review_lessons": {
    label: "Sprint notes",
    read: async (id) => found((await api.sprints()).find((s) => s.id === id)).review_lessons,
    write: async (id, v) => {
      await api.updateSprint(id, { review_lessons: v });
      again("sprints");
    },
  },
  "board.title": {
    label: "Board title",
    oneLine: true,
    read: async (id) => found((await api.boards()).find((b) => b.id === id)).title,
    write: async (id, v) => {
      await api.updateBoard(id, { title: v });
      again("boards");
      again("board", id);
    },
  },
  "skill.category": {
    label: "Skill category",
    oneLine: true,
    read: async (id) => found((await api.skills()).categories.flatMap((c) => c.rows).find((r) => r.skill.id === id)).skill.category,
    write: async (id, v) => {
      await api.updateSkill(id, { category: v });
      again("skills");
    },
  },
  "document.title": {
    label: "Document title",
    oneLine: true,
    read: async (id) => (await api.document(id)).title,
    write: async (id, v) => {
      await api.updateDocument(id, { title: v });
      again("documents");
      again("document", id);
    },
  },
} satisfies Record<string, Kind>;

export type KindName = keyof typeof KINDS;

const PREFIX = "ppos:keep:";

function browserStore(): FieldStore | null {
  try {
    return window.localStorage;
  } catch {
    return null;
  }
}

/** "Failed to fetch" means nothing to a person. */
function friendly(message: string): string {
  return /failed to fetch|networkerror|load failed|network request failed/i.test(message) ? "you're offline, or Personal OS isn't running" : message;
}

export class Kept {
  readonly saver: FieldSaver;
  readonly listeners = new Set<(v: string) => void>();
  readonly savedListeners = new Set<(v: string) => void>();
  private same: (v: string) => string;
  /** What the last save replaced: a list read before that save may still hold it for a moment. */
  private replaced: { text: string; until: number } | null = null;

  constructor(
    readonly kind: KindName,
    readonly id: string,
    server: string,
  ) {
    const k: Kind = KINDS[kind];
    const same = k.same ?? ((v: string) => v.trim());
    this.same = same;
    const toastId = `keep-${kind}-${id}`;
    const show = k.show ?? ((v: string) => v);
    this.saver = new FieldSaver(
      {
        key: `${PREFIX}${kind}|${id}`,
        store: browserStore(),
        send: async (value, base, keepalive) => {
          if (!keepalive) {
            const now = same(await k.read(id));
            if (now !== same(base) && now !== same(value)) throw Object.assign(new Error("changed elsewhere"), { status: 409 });
          }
          await k.write(id, value, keepalive);
          this.replaced = { text: same(base), until: Date.now() + 5000 };
          this.savedListeners.forEach((l) => l(value));
        },
        fetchServer: () => k.read(id),
        onValue: (v) => this.listeners.forEach((l) => l(v)),
        ask: k.oneLine
          ? (theirs, mine, choose) => {
              toast.warning(`${k.label} was changed elsewhere`, {
                id: toastId,
                duration: Infinity,
                description: `There it is now “${show(theirs)}”. You typed “${show(mine)}”.`,
                action: { label: "Use mine", onClick: choose.mine },
                cancel: { label: "Keep theirs", onClick: choose.theirs },
              });
            }
          : undefined,
        notify: (e) => {
          if (e.kind === "error") {
            toast.error(`${k.label} not saved yet: ${friendly(e.message)}`, {
              id: toastId,
              duration: Infinity,
              closeButton: true,
              description: "What you typed is kept on this device and sent again.",
              action: { label: "Retry", onClick: e.retry },
            });
            return;
          }
          toast.dismiss(toastId);
          if (e.kind === "ok") toast.success(`${k.label} saved`, { id: `${toastId}-ok`, duration: 3000 });
          else if (e.kind === "conflict") toast.warning(`${k.label} changed elsewhere: both texts are kept`, { id: `${toastId}-c`, duration: 12_000, closeButton: true, description: "Yours is under a “Conflict copy” line." });
          else toast(`Sending the ${k.label.toLowerCase()} you typed earlier`, { id: `${toastId}-r`, duration: 4000 });
        },
      },
      server,
    );
  }

  /** The data was read again. */
  follow(server: string): void {
    const s = this.saver;
    if (s.dirty || this.same(server) === this.same(s.base)) return;
    if (this.replaced && Date.now() < this.replaced.until && this.same(server) === this.replaced.text) return;
    s.adopt(server);
    this.listeners.forEach((l) => l(server));
  }
}

const all = new Map<string, Kept>();
let listening = false;

function listen(): void {
  if (listening) return;
  listening = true;
  const each = (fn: (s: FieldSaver) => unknown) => () => all.forEach((k) => void fn(k.saver));
  // Closing: what was typed a moment ago goes with a request that survives the page. A save that has failed is not
  // sent blind; it stays in this browser and is compared with the server next time.
  window.addEventListener("pagehide", each((s) => !s.failing && s.dirty && s.flush(true)));
  window.addEventListener("online", each((s) => s.resume()));
  document.addEventListener("visibilitychange", () => {
    each((s) => (document.visibilityState === "hidden" ? !s.failing && s.dirty && s.flush() : s.resume()))();
  });
  registerUnsaved(() => [...all.values()].some((k) => k.saver.dirty));
}

export function keptField(kind: KindName, id: string, server: string): Kept {
  listen();
  const key = `${PREFIX}${kind}|${id}`;
  let k = all.get(key);
  if (k) k.follow(server);
  else {
    k = new Kept(kind, id, server);
    all.set(key, k);
    k.saver.recover(server);
  }
  return k;
}

/** At start: send what an earlier visit of this browser could not save, whether or not its field is opened again. */
export function resumeKept(): void {
  const store = browserStore();
  if (!store) return;
  let stored: string[] = [];
  try {
    stored = Object.keys(window.localStorage).filter((key) => key.startsWith(PREFIX));
  } catch {
    return;
  }
  for (const key of stored) {
    const [kind, id] = key.slice(PREFIX.length).split("|");
    const pending = readPending(store, key);
    if (pending && id && kind && Object.prototype.hasOwnProperty.call(KINDS, kind)) keptField(kind as KindName, id, pending.base);
  }
}

