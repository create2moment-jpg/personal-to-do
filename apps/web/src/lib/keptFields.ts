/**
 * The inline fields that save themselves (a task's title, a sprint goal, a review...), on top of fieldSaver.ts.
 *
 * A field's saver lives here, not in its component: leaving the page, closing a panel or opening it again goes on
 * with the same saver, so saves of one field arrive in the order typed. What the server has not confirmed is kept in
 * this browser and sent again, also after a reload (`resumeKept`). Each save says which text it was typed over: when
 * another window changed it meanwhile, the server refuses it, and both texts are kept or the person is asked.
 *
 * Text of a locked thing must never be given to this module: a locked note or board has its own savers, and the
 * fields of a dialogue whose note is locked are only shown, not edited. Text typed before the thing was locked is
 * another matter: whatever belongs to a note, board or occasion says so below (`registerKeptOwner`), and no copy of it
 * stays in this browser once that is locked or gone, whichever view is open.
 */
import { toast } from "sonner";
import { api, type SaveKeys } from "./api";
import { askWhich, sayDeleted } from "./askWhich";
import { holdTab, tabAlive } from "./boardSync";
import { errorCode, errorStatus, FieldSaver, type FieldStore, readPending } from "./fieldSaver";
import { ensureUnlocked } from "./lock";
import { onLockSignal } from "./lockSignal";
import { afterComposition, quiet } from "./takeover";
import { OWN_TEXT } from "./ownLines";
import { UNDONE } from "./fieldMerge";
import { invalidateTasks, invalidateTime, keys, queryClient } from "./queries";
import type { DialogueFieldIn, MandalaOut } from "./api.gen";
import type { Project, ProjectPage, Task, WeeklyObjective } from "./types";
import { askBeforeLosing, NOT_KEPT, registerFlush, registerUnsaved } from "./unsaved";

interface Kind {
  label: string;
  /** The text the server has now. */
  read: (id: string) => Promise<string>;
  /** `base`: the text it was typed over. The server refuses it (409) when it holds another one by now. */
  write: (id: string, value: string, base: string, keepalive: boolean, keys: SaveKeys) => Promise<unknown>;
  /** A box of lines: two windows are merged line by line (fieldMerge.ts). */
  lines?: boolean | ((id: string) => boolean);
  /** One line of text: a changed server text is asked about instead of putting both into the field. */
  oneLine?: boolean;
  /** How the server stores it, for comparing. */
  same?: (value: string) => string;
  /** How it reads in a question. */
  show?: (value: string) => string;
  /** What it belongs to, for messages that come while another page is open. */
  of?: (id: string) => string | undefined;
}

function found<T>(x: T | undefined): T {
  if (x === undefined) throw Object.assign(new Error("it no longer exists"), { status: 404 });
  return x;
}

const again = (...queryKey: string[]) => void queryClient.invalidateQueries({ queryKey });

/** Archived ones too: their page can be open. */
const projectNow = async (id: string) => found((await api.allProjects()).find((p) => p.id === id));

function againProjects(saved: Project): void {
  // a page kept from before must not show the older text again when it is opened next
  queryClient.setQueriesData<ProjectPage>({ queryKey: ["project-page", saved.id] }, (old) => (old && "project" in old ? { ...old, project: saved } : old));
  void queryClient.invalidateQueries({ queryKey: keys.projects });
  again("project-stats");
  invalidateTasks(queryClient);
}

/** The name as the pages read before have it. */
export const projectName = (id: string): string | undefined =>
  queryClient.getQueryData<Project[]>([...keys.projects, "all"])?.find((p) => p.id === id)?.name ??
  queryClient.getQueriesData<Partial<ProjectPage>>({ queryKey: ["project-page", id] }).find(([, page]) => page?.project)?.[1]?.project?.name; // an opened week is kept under the same key

export const tagList = (v: string) => v.split(/[\s,]+/).filter(Boolean);

function taskKind(label: string, field: "title" | "area" | "tags" | "description" | "notes", oneLine: boolean): Kind {
  return {
    label,
    oneLine,
    read: async (id) => {
      const t = await api.task(id);
      return field === "tags" ? t.tags.join(" ") : (t[field] ?? "");
    },
    write: async (id, v, base, keepalive, keep) => {
      const changes = (x: string): Partial<Task> => (field === "tags" ? { tags: tagList(x) } : field === "area" ? { area: x.trim() || null } : { [field]: x });
      const saved = await api.updateTask(id, { ...changes(v), base: changes(base), ...keep }, keepalive);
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
    write: async (day, v, base, keepalive, keep) => {
      await api.saveReview(day, { [field]: v, base: { [field]: base }, ...keep }, keepalive);
      again("today");
    },
  };
}

function weekReview(label: string, field: "review_wins" | "review_lessons" | "review_risks" | "review_next_focus"): Kind {
  return {
    label,
    read: async (day) => (await api.week(day)).plan[field] ?? "",
    write: async (day, v, base, keepalive, keep) => {
      await api.updateWeek(day, { [field]: v, base: { [field]: base }, ...keep }, keepalive);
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
    write: async (day, v, base, keepalive, keep) => {
      await api.updateDay(day, { objective: v, base: { objective: base }, ...keep }, keepalive);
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
    write: async (day, v, base, keepalive, keep) => {
      await api.updateWeek(day, { objectives: objectiveList(v), base: { objectives: objectiveList(base) }, ...keep }, keepalive);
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
    write: async (id, v, base, keepalive, keep) => {
      await api.updateSprint(id, { goal: v, base: { goal: base }, ...keep }, keepalive);
      again("sprints");
    },
  },
  "sprint.review_lessons": {
    label: "Sprint notes",
    read: async (id) => found((await api.sprints()).find((s) => s.id === id)).review_lessons,
    write: async (id, v, base, keepalive, keep) => {
      await api.updateSprint(id, { review_lessons: v, base: { review_lessons: base }, ...keep }, keepalive);
      again("sprints");
    },
  },
  "sprint.name": {
    label: "Sprint name",
    oneLine: true,
    read: async (id) => found((await api.sprints()).find((s) => s.id === id)).name,
    write: async (id, v, base, keepalive, keep) => {
      await api.updateSprint(id, { name: v.trim(), base: { name: base.trim() }, ...keep }, keepalive);
      again("sprints");
    },
  },
  "project.name": {
    label: "Project name",
    oneLine: true,
    read: async (id) => (await projectNow(id)).name,
    write: async (id, v, base, keepalive, keep) => {
      againProjects(await api.updateProject(id, { name: v.trim(), base: { name: base.trim() }, ...keep }, keepalive));
    },
  },
  "project.area": {
    label: "Project area",
    oneLine: true,
    read: async (id) => (await projectNow(id)).area ?? "",
    write: async (id, v, base, keepalive, keep) => {
      againProjects(await api.updateProject(id, { area: v.trim() || null, base: { area: base.trim() || null }, ...keep }, keepalive));
    },
  },
  "project.next_step": {
    label: "Next step",
    of: projectName,
    oneLine: true,
    read: async (id) => (await projectNow(id)).next_step,
    write: async (id, v, base, keepalive, keep) => {
      againProjects(await api.updateProject(id, { next_step: v, base: { next_step: base }, ...keep }, keepalive));
    },
    same: (v) => v.replace(/[\r\n]+/g, " ").trim(),
  },
  "series.topic": {
    label: "Topic",
    oneLine: true,
    read: async (key) => found((await api.meetingSeries()).find((s) => s.series_key === key)).topic ?? "",
    write: async (key, v, base, keepalive, keep) => {
      await api.updateSeries(key, { topic: v || null, base: { topic: base || null }, ...keep }, keepalive);
      invalidateTime(queryClient);
    },
  },
  "board.title": {
    label: "Board title",
    oneLine: true,
    read: async (id) => found((await api.boards()).find((b) => b.id === id)).title,
    write: async (id, v, base, keepalive, keep) => {
      const saved = await api.updateBoard(id, { title: v, base: { title: base }, ...keep }, keepalive);
      // links in notes followed on the server
      again("note");
      if (saved.links_why === "locked") sayLockedOnce();
      else if (saved.links_why) toast.warning(saved.links_why === "taken" ? `Another board is called “${saved.title}” too` : `“${saved.title}” cannot be written in a link`, { description: "Links in notes keep the old name until you rename this board again." });
      again("boards");
      again("board", id);
    },
  },
  "skill.category": {
    label: "Skill category",
    oneLine: true,
    read: async (id) => found((await api.skills()).categories.flatMap((c) => c.rows).find((r) => r.skill.id === id)).skill.category,
    write: async (id, v, base, keepalive, keep) => {
      await api.updateSkill(id, { category: v, base: { category: base }, ...keep }, keepalive);
      again("skills");
    },
  },
  "person.role": {
    label: "Role",
    oneLine: true,
    read: async (id) => (await api.person(id)).role,
    write: async (id, v, base, keepalive, keep) => {
      await api.updatePerson(id, { role: v, base: { role: base }, ...keep }, keepalive);
      again("person", id);
      again("people-overview");
    },
  },
  // a review or dialogue (B-180): "title" is its id; the other fields "id:name:line" (no line: "")
  "dialogue.title": {
    label: "Title",
    oneLine: true,
    read: async (id) => (await api.dialogue(id)).title,
    write: async (id, v, base, keepalive, keep) => {
      await api.keepDialogueField(id, { name: "title", text: v, base: { text: base }, ...keep }, keepalive);
      again("dialogues");
      again("dialogue", id);
    },
  },
  "dialogue.field": {
    label: "What you typed for the dialogue",
    // what to ask, what to agree on and a line of one's own are boxes of lines
    lines: (at) => ["ask", "agree", "text"].includes(at.split(":")[1]!),
    read: async (at) => {
      const [id, name, item] = at.split(":") as [string, string, string];
      return (await api.dialogueField(id, name, item)).text;
    },
    write: async (at, v, base, keepalive, keep) => {
      const [id, name, item] = at.split(":") as [string, DialogueFieldIn["name"], string];
      try {
        await api.keepDialogueField(id, { name, item: item || null, text: v, base: { text: base }, ...keep }, keepalive);
      } catch (e) {
        // locked with its page meanwhile: nothing of it stays readable in this browser (the field keeps it)
        if (errorStatus(e) === 423) {
          forgetDialogue(id);
          again("dialogue", id); // locked elsewhere: the screen shows it
        }
        throw e;
      }
      again("dialogue", id);
    },
  },
  // a cell of a mandala chart: "chart:place"; a part is one cell that is shown twice
  "mandala.cell": {
    label: "Cell of a mandala chart",
    oneLine: true,
    same: (v) => v.split(/\s+/).filter(Boolean).join(" "), // a space typed between two words stays while the word comes
    read: async (at) => {
      const [id, place] = at.split(":") as [string, string];
      return (await api.mandala(id)).cells[place]?.text ?? "";
    },
    write: async (at, v, base, keepalive, keep) => {
      const [id, place] = at.split(":") as [string, string];
      const saved = await api.writeMandalaCell(id, place, { text: v, base: { text: base }, ...keep }, keepalive);
      await queryClient.cancelQueries({ queryKey: ["mandala", id] }); // an answer from before this save
      // only this cell: answers to cells saved at the same time may come in another order
      queryClient.setQueryData<MandalaOut>(["mandala", id], (now) => now && { ...now, topic: place === "0" ? saved.topic : now.topic, cells: { ...now.cells, [place]: saved.cells[place]! } });
      if (!queryClient.getQueryData(["mandala", id])) again("mandala", id); // its first reading was cancelled
      again("mandalas");
    },
  },
  "prepare.lines": {
    label: "Your lines for the meeting",
    lines: true,
    read: async (key) => (await api.prepareLines(key)).text,
    write: async (key, v, base, keepalive, keep) => {
      try {
        await api.keepPrepareLines({ key, text: v, base: { text: base }, ...keep }, keepalive);
      } finally {
        again("prepare"); // also when refused: the note may have been locked elsewhere
      }
    },
  },
  "document.title": {
    label: "Document title",
    oneLine: true,
    read: async (id) => (await api.document(id)).title,
    write: async (id, v, base, keepalive, keep) => {
      await api.updateDocument(id, { title: v, base: { title: base }, ...keep }, keepalive);
      again("documents");
      again("document", id);
    },
  },
} satisfies Record<string, Kind>;

export type KindName = keyof typeof KINDS;

const PREFIX = "ppos:keep:";
/** Each window keeps its own copies (`<field>@<page>`): they never overwrite or send one another's while open. */
const PAGE = `k${Math.random().toString(36).slice(2, 10)}`;
const storageKey = (kind: string, id: string, owner = PAGE) => `${PREFIX}${kind}|${id}@${owner}`;

function browserStore(): FieldStore | null {
  try {
    return window.localStorage;
  } catch {
    return null;
  }
}

/** It cannot be known whether a locked note links a renamed board: said once per window, as "may". */
function sayLockedOnce(): void {
  const at = "ppos:said:locked-links";
  if (sessionStorage.getItem(at)) return;
  sessionStorage.setItem(at, "1");
  toast.warning("Locked notes may still link to this board by its old name");
}

/** "Failed to fetch" means nothing to a person. */
function friendly(message: string): string {
  return /failed to fetch|networkerror|load failed|network request failed/i.test(message) ? "you're offline, or Personal OS isn't running" : message;
}

const lanes = new Map<string, Promise<unknown>>();

/** Reading and writing one field is one step: two copies of it, here or in two windows, are compared one after the other. */
function inTurn<T>(field: string, job: () => Promise<T>): Promise<T> {
  if (navigator.locks?.request) return navigator.locks.request(`ppos-keep-field:${field}`, job) as Promise<T>;
  const next = (lanes.get(field) ?? Promise.resolve()).then(job, job);
  lanes.set(field, next.catch(() => undefined));
  return next;
}

export class Kept {
  readonly saver: FieldSaver;
  /** The fields that show the text. `old`: what it changed from, for a field with the caret in it to keep it in place. */
  readonly listeners = new Set<(v: string, old?: string) => void>();
  readonly savedListeners = new Set<(v: string) => void>();
  private same: (v: string) => string;
  /** A locked board's: typed text stays on the page, none of it in this browser's storage. */
  private secret = false;
  /** What it belongs to is locked or gone (`checkKept`): the same, however the field on screen is set. */
  private closed = false;
  private readonly key: string;
  /** What the last save replaced: a list read before that save may still hold it for a moment. */
  private replaced: { text: string; until: number } | null = null;

  constructor(
    readonly kind: KindName,
    readonly id: string,
    server: string,
    key = storageKey(kind, id),
  ) {
    this.key = key;
    const k: Kind = KINDS[kind];
    const browser = browserStore();
    const store: FieldStore | null = browser && {
      getItem: (at) => browser.getItem(at),
      removeItem: (at) => browser.removeItem(at),
      setItem: (at, v) => {
        if (this.secret || this.closed) throw new Error("not kept"); // the saver then asks before the page is closed
        browser.setItem(at, v);
      },
    };
    const same = k.same ?? ((v: string) => v.trim());
    this.same = same;
    // remembered: when it is said that it was deleted, its name may be gone from what was read
    let owner = k.of?.(id);
    const label = () => ((owner = k.of?.(id) ?? owner) ? `${k.label} of “${owner}”` : k.label);
    const toastId = `keep-${key}`;
    const show = k.show ?? ((v: string) => v);
    this.saver = new FieldSaver(
      {
        key,
        store,
        send: (value, base, keepalive, keys) => {
          const put = async () => {
            try {
              await k.write(id, value, base, keepalive, keys);
            } catch (e) {
              if (errorCode(e) === "AlreadySavedError") {
                void queryClient.invalidateQueries(); // nothing on the page saw it arrive
                throw e;
              }
              if (errorStatus(e) !== 409 || keepalive) throw e; // closing: what was refused is offered at the next start
              const now = same(await k.read(id));
              // the server's own refusal (a name that is taken) is not "changed elsewhere": it is said, not asked about
              if (errorCode(e) !== "ChangedElsewhereError" && now === same(base)) throw Object.assign(new Error((e as Error).message), { status: 422 });
              if (now !== same(value)) throw e;
            }
            this.replaced = { text: same(base), until: Date.now() + 5000 };
            this.savedListeners.forEach((l) => l(value));
          };
          return keepalive ? put() : inTurn(`${kind}|${id}`, put); // a page that is closing cannot wait for its turn
        },
        fetchServer: () => k.read(id),
        onValue: (v, old) => this.listeners.forEach((l) => l(v, old)),
        quiet,
        lines: typeof k.lines === "function" ? k.lines(id) : k.lines,
        keepBoth: !k.oneLine,
        ask: (theirs, mine, choose) => askWhich(label(), toastId, show(theirs), show(mine), choose),
        notify: (e) => {
          changed();
          if (e.kind === "error" && e.status === 404) {
            sayDeleted(label(), toastId, show(this.saver.value), () => this.saver.discard());
            return;
          }
          if (e.kind === "error" && e.status === 507) return; // the banner says it: kept, and sent again
          if (e.kind === "error" && e.status === 423 && kind === "prepare.lines") {
            this.keepSecret(true); // locked meanwhile: no copy of it stays in this browser
            void resumeKept(); // says it, with a way to copy the text
            return;
          }
          if (e.kind === "error" && e.status === 422 && kind === "prepare.lines" && this.saver.value.length > OWN_TEXT) {
            toast.error("Too long to save", { id: toastId, duration: 12_000, closeButton: true, description: `${e.kept ? "What you typed stays on this page and in this browser." : "What you typed stays on this page."} Shorten it and it is saved.` });
            return;
          }
          if (e.kind === "error") {
            toast.error(`${k.label} not saved yet: ${friendly(e.message)}`, {
              id: toastId,
              duration: Infinity,
              closeButton: true,
              description: !e.kept && (this.secret || this.closed) ? (kind === "board.title" ? "The name of a locked board is not kept in this browser: leave this page open, unlock, and it is saved (or choose Retry)." : "It is locked, so this is not kept in this browser: leave this window open, unlock, and it is saved (or choose Retry).") : !e.kept ? NOT_KEPT : e.status === 422 ? "What you typed is kept on this device." : "What you typed is kept on this device and sent again.",
              // a dialogue's save asks nothing by itself: this press is where the password is asked for
              action: { label: "Retry", onClick: e.status === 423 && kind.startsWith("dialogue.") ? () => void ensureUnlocked("Unlock to save what you typed").then((ok) => void (ok && e.retry())) : e.retry },
            });
            return;
          }
          toast.dismiss(toastId);
          if (e.kind === "ok") toast.success(`${k.label} saved`, { id: `${toastId}-ok`, duration: 3000 });
          else if (e.kind === "conflict" && e.undone) toast.warning(`${k.label} ${UNDONE[e.undone]}`, { id: `${toastId}-c`, duration: 12_000, closeButton: true });
          else if (e.kind === "conflict") toast.warning(`${k.label} changed elsewhere: both texts are kept`, { id: `${toastId}-c`, duration: 12_000, closeButton: true, description: "Yours is under a “Conflict copy” line." });
          else toast(`Sending the ${k.label.toLowerCase()} you typed earlier`, { id: `${toastId}-r`, duration: 4000 });
        },
      },
      server,
    );
  }

  keepSecret(secret: boolean): void {
    const hide = secret && !this.secret;
    this.secret = secret;
    if (hide) this.unstore();
  }

  /** Its own "not saved yet" goes: one message says it. */
  hush(): void {
    toast.dismiss(`keep-${this.key}`);
  }

  shut(closed: boolean): void {
    this.closed = closed;
    if (closed) this.unstore();
  }

  private unstore(): void {
    browserStore()?.removeItem(this.key);
    this.saver.persistAgain(); // unsent text is now on the page only: closing it asks first
    changed();
  }

  /** The data was read again. */
  follow(server: string): void {
    const s = this.saver;
    if (s.dirty || this.same(server) === this.same(s.base)) return;
    if (this.replaced && Date.now() < this.replaced.until && this.same(server) === this.replaced.text) return;
    const old = s.value;
    s.adopt(server);
    this.listeners.forEach((l) => l(server, old));
  }
}

const all = new Map<string, Kept>();
let listening = false;

function listen(): void {
  if (listening) return;
  listening = true;
  const each = (fn: (s: FieldSaver) => unknown) => () => all.forEach((k) => void fn(k.saver));
  // Closing, or going out of sight (a phone may end the page there): what was typed a moment ago goes with a request
  // that survives the page. What does not arrive stays in this browser.
  holdTab(PAGE);
  // a window that was closed leaves its copies: taken over when one comes back to the front
  window.addEventListener("focus", () => void resumeKept());
  onLockSignal(() => void resumeKept()); // locked here or in another window, whichever view is open
  window.addEventListener("pagehide", each((s) => !s.failing && s.dirty && s.flush(true)));
  window.addEventListener("online", each((s) => s.resume()));
  document.addEventListener("visibilitychange", () => {
    // (a field still being typed in that is sent only when left stays so: looking at another tab is not leaving it)
    each((s) => (s.held ? undefined : document.visibilityState === "hidden" ? !s.failing && s.dirty && s.flush(true) : s.failing ? s.resume() : s.dirty && s.flush()))();
  });
  registerUnsaved(() => [...all.values()].some((k) => k.saver.dirty));
  registerFlush(() => Promise.all([...all.values()].map((k) => (k.saver.failing ? k.saver.retry() : k.saver.dirty && k.saver.flush()))));
  window.addEventListener("ppos-lock-removed", () => void resumeKept());
  askBeforeLosing(() => [...all.values()].some((k) => k.saver.atRisk) || [...heldLines].some(([at]) => !browserStore()?.getItem(at)));
}

const watching = new Set<() => void>();
const changed = () => watching.forEach((l) => l());
/** Told whenever a save went through or did not. */
export const onKeptChange = (l: () => void): (() => void) => {
  watching.add(l);
  return () => void watching.delete(l);
};

/** A line of one's own for a dialogue, typed and not added yet: it stays while this page is open. */
const heldLines = new Map<string, string>(); // by the storage key
const LINES = "ppos:dialogue-line:";
/** The page this tab showed before (a reload): its line is the first to come back. */
const BEFORE_ME = (() => {
  try {
    const before = sessionStorage.getItem("ppos-kept-page");
    sessionStorage.setItem("ppos-kept-page", PAGE);
    return before;
  } catch {
    return null;
  }
})();
/** One for each window, so that two of them never write over each other's. */
const lineKey = (id: string) => `${LINES}${id}@${PAGE}`;
const lineText = (at: string): string => heldLines.get(at) ?? browserStore()?.getItem(at) ?? "";
export const heldLine = (id: string): string => lineText(lineKey(id));

/** Every half-typed line this page knows of: its own, and what the browser keeps. */
function lineKeys(): string[] {
  let stored: string[] = [];
  try {
    stored = Object.keys(window.localStorage).filter((key) => key.startsWith(LINES));
  } catch {
    /* there is no storage */
  }
  return [...new Set([...heldLines.keys(), ...stored])];
}

/** Typed in another window that is still open: that window's own affair. */
async function otherWindows(at: string): Promise<boolean> {
  const tab = at.split("@")[1];
  return !!tab && tab !== PAGE && (await tabAlive(tab));
}

/** Lines of this dialogue left by windows that were closed (or by this one before a reload). */
export async function leftLines(id: string): Promise<{ at: string; text: string }[]> {
  const out: { at: string; text: string }[] = [];
  for (const at of lineKeys()) {
    if (at === lineKey(id) || dialogueOwner.of(at) !== id || (await otherWindows(at))) continue;
    const text = lineText(at); // read after the wait: another window may have taken it
    if (text) out.push({ at, text });
  }
  const own = (l: { at: string }) => Number(l.at.endsWith(`@${BEFORE_ME}`));
  return out.sort((a, b) => own(b) - own(a));
}

export function dropLine(at: string): void {
  heldLines.delete(at);
  try {
    window.localStorage.removeItem(at);
  } catch {
    /* there is no storage */
  }
  changed();
}
export function holdLine(id: string, text: string, keep: boolean): void {
  listen();
  if (text) heldLines.set(lineKey(id), text);
  else {
    heldLines.delete(lineKey(id));
    toast.dismiss(`unsent-dialogue:${id}`);
  }
  try {
    if (text && keep) window.localStorage.setItem(lineKey(id), text);
    else window.localStorage.removeItem(lineKey(id));
  } catch {
    /* kept on the page only */
  }
  changed();
}

/** What is typed for this dialogue and not saved: the field's name, and the text. */
export function unsentFor(id: string): { at: string; name: string; text: string }[] {
  return [...all.values()].flatMap((k) => (k.kind === "dialogue.field" && k.id.startsWith(`${id}:`) && k.saver.dirty ? [{ at: k.id, name: k.id.split(":")[1]!, text: k.saver.value }] : []));
}

/** The lock is open again: what was refused is sent. */
export function sendDialogue(id: string): void {
  all.forEach((k) => k.kind === "dialogue.field" && k.id.startsWith(`${id}:`) && k.saver.dirty && void (k.saver.failing ? k.saver.retry() : k.saver.flush()));
}

/** "locked": the server still takes what was typed. "closed": locked, and nothing can be sent until the lock is open. */
type OwnerState = "open" | "locked" | "closed" | "gone";

/** Text this browser keeps for a note, board or occasion that can be locked or deleted. */
export interface KeptOwner {
  /** What it is, for the message. */
  name: string;
  /** What the message says when it is locked, in place of "Not saved: this … is locked". */
  locked?: string;
  /** The storage key of a kept text: whom it belongs to; null: not of this kind. */
  of: (key: string) => string | null;
  state: (owner: string) => Promise<OwnerState>;
}

const owners: KeptOwner[] = [];
export function registerKeptOwner(owner: KeptOwner): void {
  owners.push(owner);
}

const dialogueOwner: KeptOwner = {
  name: "dialogue",
  of: (key) => /^ppos:(?:keep:dialogue\.field\||dialogue-line:)([^:@]+)/.exec(key)?.[1] ?? null,
  state: async (id) => {
    const d = await api.dialogue(id);
    return !d.content ? "closed" : d.sealed || d.note.state === "locked" ? "locked" : "open";
  },
};
registerKeptOwner(dialogueOwner);
// the lines of a preparation sheet go into the meeting's note (a person's own lines belong to no note)
registerKeptOwner({
  name: "meeting",
  locked: "This note is locked now",
  of: (key) => /^ppos:keep:prepare\.lines\|meeting:([^:@]+)/.exec(key)?.[1] ?? null,
  // a locked note takes no new line, whether or not the lock is open
  state: async (id) => ((await api.prepareSheet({ meetingId: id })).note.state === "locked" ? "closed" : "open"),
});
registerKeptOwner({
  name: "board",
  of: (key) => /^ppos:keep:board\.title\|([^@]+)@/.exec(key)?.[1] ?? null,
  state: async (id) => (found((await api.boards()).find((b) => b.id === id)).locked ? "locked" : "open"),
});

/** No copy of this owner's text stays in the browser; what a field holds stays on the page. */
function shutOwner(owner: KeptOwner, id: string): Kept[] {
  const mine = [...all].filter(([key]) => owner.of(key) === id).map(([, k]) => k);
  mine.forEach((k) => k.shut(true));
  try {
    for (const key of lineKeys()) {
      if (owner.of(key) !== id) continue;
      const text = heldLines.get(key) ?? window.localStorage.getItem(key);
      if (text) heldLines.set(key, text);
      window.localStorage.removeItem(key);
    }
  } catch {
    /* there is no storage */
  }
  return mine;
}

const said = new Map<string, string>(); // message -> the text it was said for

/** Text the server never had, of something locked or gone: said once, with a way to copy it. */
function sayUnsent(owner: KeptOwner, id: string, state: OwnerState, texts: string[]): void {
  const at = `unsent-${owner.name}:${id}`;
  const all_ = texts.join("\n\n");
  if (!all_) {
    said.delete(at);
    return void toast.dismiss(at);
  }
  if (said.get(at) === all_) return;
  said.set(at, all_);
  toast.warning(state !== "gone" && owner.locked ? owner.locked : `Not saved: this ${owner.name} is ${state === "gone" ? "deleted" : "locked"}`, {
    id: at,
    duration: Infinity,
    closeButton: true,
    description: all_.length > 120 ? `${all_.slice(0, 120)}…` : all_,
    action: { label: "Copy", onClick: () => void navigator.clipboard.writeText(all_).then(() => toast.success("Copied"), () => toast.error("Could not copy")) },
  });
}

/** The lock that was said is gone: the message goes, and what was typed is in its place again, kept and sent. */
async function unlockedAgain(owner: KeptOwner, id: string): Promise<void> {
  toast.dismiss(`unsent-${owner.name}:${id}`);
  for (const [key, text] of heldLines) {
    if (owner.of(key) !== id) continue;
    try {
      window.localStorage.setItem(key, text);
    } catch {
      /* kept on the page only */
    }
  }
  const mine = [...all].filter(([key, k]) => owner.of(key) === id && k.saver.dirty).map(([, k]) => k);
  mine.forEach((k) => k.saver.persistAgain());
  changed();
  await Promise.all(mine.map((k) => (k.saver.failing ? k.saver.retry() : k.saver.flush())));
}

/**
 * Every kept text of a note, board or occasion is checked against the server (locked or deleted here, in another window
 * or on another device). What did not reach the server is sent if it still can be, and otherwise said.
 */
async function checkKept(): Promise<void> {
  let stored: string[] = [];
  try {
    stored = Object.keys(window.localStorage);
  } catch {
    /* there is no storage */
  }
  for (const owner of owners) {
    const unsaved = [...all].filter(([, k]) => k.saver.dirty).map(([key]) => key);
    const prefix = `unsent-${owner.name}:`;
    const ids = new Set([...stored.filter((k) => k.startsWith(LINES)), ...heldLines.keys(), ...unsaved].flatMap((key) => owner.of(key) ?? []));
    said.forEach((_text, at) => at.startsWith(prefix) && ids.add(at.slice(prefix.length)));
    for (const id of ids) {
      let state: OwnerState;
      try {
        state = await owner.state(id);
      } catch (e) {
        if (errorStatus(e) !== 404) continue; // not knowing is not "locked": looked at again later
        state = "gone";
      }
      if (state === "open") {
        all.forEach((k, key) => owner.of(key) === id && k.shut(false));
        if (said.delete(`${prefix}${id}`)) await unlockedAgain(owner, id);
        continue;
      }
      const mine = shutOwner(owner, id);
      // (with the lock closed a try would only bring up the password question, unasked)
      if (state === "locked") await Promise.all(mine.filter((k) => k.saver.dirty).map((k) => (k.saver.failing ? k.saver.retry() : k.saver.flush())));
      if (state !== "locked") mine.filter((k) => k.saver.dirty).forEach((k) => k.hush());
      for (const key of [...heldLines.keys()]) if (owner.of(key) === id && (await otherWindows(key))) heldLines.delete(key);
      const lines = [...heldLines].filter(([key]) => owner.of(key) === id).map(([, text]) => text);
      sayUnsent(owner, id, state, [...mine.filter((k) => k.saver.dirty).map((k) => k.saver.value), ...lines]);
      mine.forEach((k) => k.savedListeners.add(() => void toast.dismiss(`unsent-${owner.name}:${id}`)));
    }
  }
}

/** A save of a dialogue's field was refused as locked. */
export function forgetDialogue(id: string): void {
  shutOwner(dialogueOwner, id);
}

export function keptField(kind: KindName, id: string, server: string): Kept {
  listen();
  const key = storageKey(kind, id);
  let k = all.get(key);
  if (k) k.follow(server);
  else {
    k = new Kept(kind, id, server);
    all.set(key, k);
    k.saver.recover(server);
  }
  return k;
}

/**
 * A change the app makes to a field's text, to what it holds at this moment: shown, kept and sent like typing, and a
 * caret in it stays where it was.
 */
export function changeKept(kind: KindName, id: string, server: string, change: (now: string) => string): void {
  if (afterComposition(() => changeKept(kind, id, server, change))) return;
  const kept = all.get(storageKey(kind, id)) ?? keptField(kind, id, server);
  const old = kept.saver.value;
  const next = change(old);
  if (next === old) return;
  kept.saver.change(next);
  kept.listeners.forEach((l) => l(next, old));
  void kept.saver.flush();
}

/** The lines of a box the server never took, out of that box (and its copy in this browser), to go elsewhere. */
export function takeUnsaved(kind: KindName, id: string): string[] {
  const saver = all.get(storageKey(kind, id))?.saver;
  if (!saver?.dirty) return [];
  const had = new Set(saver.base.split("\n").map((l) => l.trim()));
  const lines = saver.value.split("\n").map((l) => l.trim()).filter((l) => l && !had.has(l));
  saver.discard();
  if (kind === "prepare.lines") toast.dismiss(`unsent-meeting:${id.split(":")[1]}`); // they are in another box now
  return lines;
}

/** Copies of a person's role that a page from before the update left under another name. */
const OLD_ROLE = "ppos.person-role.";
function rolesFromBefore(store: FieldStore): string[] {
  const moved: string[] = [];
  try {
    for (const old of Object.keys(window.localStorage).filter((key) => key.startsWith(OLD_ROLE))) {
      const to = storageKey("person.role", old.slice(OLD_ROLE.length), "before");
      store.setItem(to, store.getItem(old)!);
      store.removeItem(old);
      moved.push(to);
    }
  } catch {
    /* it stays where it is */
  }
  return moved;
}

/**
 * Send what an earlier page (before a reload, or a window that was closed) could not save, whether or not its field
 * is opened again. Copies of a window that is still open are its own.
 */
export async function resumeKept(): Promise<void> {
  const store = browserStore();
  if (!store) return;
  listen();
  let stored: string[] = [];
  try {
    stored = Object.keys(window.localStorage).filter((key) => key.startsWith(PREFIX));
  } catch {
    return;
  }
  stored.push(...rolesFromBefore(store));
  const left: { key: string; kind: KindName; id: string; at: string }[] = [];
  for (const key of stored) {
    const [, kind, id, owner] = /^ppos:keep:([^|]+)\|(.*)@([^@]*)$/.exec(key) ?? [];
    const pending = readPending(store, key);
    if (!pending || !id || !kind || owner === PAGE || all.has(key) || !Object.prototype.hasOwnProperty.call(KINDS, kind)) continue;
    if (await tabAlive(owner!)) continue;
    left.push({ key, kind: kind as KindName, id, at: pending.at });
  }
  // the newest of a field becomes this window's (its field shows it); older ones are sent beside it, and compared
  for (const { key, kind, id } of left.sort((a, b) => b.at.localeCompare(a.at))) {
    const pending = readPending(store, key);
    if (!pending || all.has(key)) continue;
    const mine = storageKey(kind, id);
    const own = all.get(mine);
    if (!readPending(store, mine) && !own?.saver.dirty) {
      try {
        store.setItem(mine, JSON.stringify(pending));
        store.removeItem(key);
      } catch {
        continue;
      }
      if (own) own.saver.recover(pending.base);
      else keptField(kind, id, pending.base);
    } else {
      const other = new Kept(kind, id, pending.base, key);
      all.set(key, other);
      other.saver.recover(pending.base);
    }
  }
  await checkKept();
}
