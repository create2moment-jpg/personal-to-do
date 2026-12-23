import { isNoteLine } from "./noteLineText";
import { friendlyDate } from "./util";

/** ⌘K actions (B-025): turn what you type into one concrete, previewable action. Pure. */

export interface TaskRef {
  id: string;
  title: string;
  status: string;
}

export type Action =
  | { kind: "done"; task: TaskRef; label: string }
  | { kind: "move"; task: TaskRef; day: string; label: string }
  | { kind: "due"; task: TaskRef; day: string; label: string }
  | { kind: "cleardue"; task: TaskRef; label: string }
  | { kind: "timebox"; task: TaskRef; day: string; start: string; label: string }
  | { kind: "note"; title: string; label: string }
  | { kind: "board"; title: string; label: string }
  | { kind: "call"; line: string; label: string }
  | { kind: "capture"; line: string; label: string }
  | { kind: "checklist"; id: string; name: string; label: string };

/** What the shared date grammar (the capture parser, on the server) made of a phrase. */
export interface When {
  day: string | null;
  start: string | null;
  /** eod / eow: a deadline, not a day to move to. */
  deadline?: boolean;
}
/** Looks a phrase up: undefined while the answer is still on its way, null when it is no date. */
export type WhenResolver = (phrase: string) => When | null | undefined;

const MOVE_RE = /^(?:move|schedule|plan)\s+(.+)\s+(?:to|for|on)\s+(.+)$/i;
const MAX_TAIL = 4;
const CLEAR_DUE_RE = /^(?:clear|remove|drop)\s+(?:the\s+)?(?:due|deadline)(?:\s+date)?\s+(?:of\s+|on\s+|for\s+)?(.+)$/i;

/** Words at the end of `rest` that could be the "when" (1 to 4 words), shortest first. */
function tails(rest: string): { name: string; phrase: string }[] {
  const words = rest.trim().split(/\s+/);
  const out: { name: string; phrase: string }[] = [];
  for (let k = 1; k <= Math.min(MAX_TAIL, words.length - 1); k++) {
    out.push({ name: words.slice(0, words.length - k).join(" ").replace(/\s+(?:at|on|by|to|for)$/i, ""), phrase: words.slice(-k).join(" ") });
  }
  return out;
}

/**
 * The date phrases a typed command needs read by the shared grammar. Dates are not understood
 * here: capture, the add rows and this menu all ask the same parser, so one phrase works everywhere.
 */
export function commandPhrases(input: string): string[] {
  const s = input.trim();
  let m: RegExpExecArray | null;
  if ((m = MOVE_RE.exec(s))) return [m[2]!.trim()];
  if ((m = /^(?:timebox|due|deadline)\s+(.+)$/i.exec(s))) return tails(m[1]!).map((t) => t.phrase);
  return [];
}

/** Best open task for a typed name: exact, then prefix, then contains (case-insensitive). */
export function findTask(name: string, tasks: TaskRef[]): TaskRef | null {
  const n = name.trim().toLowerCase().replace(/^["“]|["”]$/g, "");
  if (n.length < 2) return null;
  const open = tasks.filter((t) => t.status !== "done");
  return (
    open.find((t) => t.title.toLowerCase() === n) ??
    open.find((t) => t.title.toLowerCase().startsWith(n)) ??
    open.find((t) => t.title.toLowerCase().includes(n)) ??
    null
  );
}

function timeboxAction(task: TaskRef, w: When, today: string): Action {
  const day = w.day ?? today;
  return { kind: "timebox", task, day, start: w.start!, label: `Timebox ${q(task)} at ${w.start} on ${friendlyDate(day, today)}` };
}

const q = (t: TaskRef) => `“${t.title}”`;

/** A deadline never plans work for today by itself, except when it is due today (or already late). */
function dueAction(task: TaskRef, day: string, today: string): Action {
  const note = day <= today ? "planned for today if not planned yet" : "brought forward to that day if planned later";
  return { kind: "due", task, day, label: `Due ${q(task)} ${friendlyDate(day, today)} (${note})` };
}

export function parseCommand(input: string, tasks: TaskRef[], today: string, checklists: { id: string; name: string }[] = [], when: WhenResolver = () => undefined): Action | null {
  const s = input.trim();
  let m: RegExpExecArray | null;
  if (isNoteLine(s)) return { kind: "capture", line: s, label: /^>/.test(s) ? `Add a line to a note: ${s.slice(1).trim()}` : `Add to today’s log: ${s.replace(/^log\s*:\s*/i, "")}` };
  if ((m = /^(?:checklist|run)\s+(.+)$/i.exec(s))) {
    const n = m[1]!.trim().toLowerCase();
    const c = checklists.find((x) => x.name.toLowerCase() === n) ?? checklists.find((x) => x.name.toLowerCase().includes(n));
    return c ? { kind: "checklist", id: c.id, name: c.name, label: `Add “${c.name}” for today` } : null;
  }
  if ((m = /^(?:done|finish|complete)\s+(.+)$/i.exec(s))) {
    const t = findTask(m[1]!, tasks);
    return t ? { kind: "done", task: t, label: `Mark ${q(t)} done` } : null;
  }
  if ((m = MOVE_RE.exec(s))) {
    const t = findTask(m[1]!, tasks);
    const w = when(m[2]!.trim());
    if (!t || !w) return null;
    if (w.deadline && w.day) return dueAction(t, w.day, today);
    if (w.start) return timeboxAction(t, w, today);
    return w.day ? { kind: "move", task: t, day: w.day, label: `Move ${q(t)} to ${friendlyDate(w.day, today)}` } : null;
  }
  if ((m = CLEAR_DUE_RE.exec(s))) {
    const t = findTask(m[1]!, tasks);
    return t ? { kind: "cleardue", task: t, label: `Clear the deadline of ${q(t)}` } : null;
  }
  if ((m = /^(?:due|deadline)\s+(.+)$/i.exec(s))) {
    for (const { name, phrase } of tails(m[1]!)) {
      const w = when(phrase);
      const t = w?.day && !w.start ? findTask(name, tasks) : null;
      if (t && w?.day) return dueAction(t, w.day, today);
    }
    return null;
  }
  if ((m = /^timebox\s+(.+)$/i.exec(s))) {
    for (const { name, phrase } of tails(m[1]!)) {
      const w = when(phrase);
      const t = w?.start ? findTask(name, tasks) : null;
      if (t && w?.start) return timeboxAction(t, w, today);
    }
    return null;
  }
  if ((m = /^(?:new\s+)?note\s+(.+)$/i.exec(s))) return { kind: "note", title: m[1]!.trim(), label: `New note “${m[1]!.trim()}”` };
  if ((m = /^(?:new\s+)?board\s+(.+)$/i.exec(s))) return { kind: "board", title: m[1]!.trim(), label: `New board “${m[1]!.trim()}”` };
  if ((m = /^(?:log\s+)?call\s+(?:with\s+)?(.+)$/i.exec(s))) return { kind: "call", line: `call: ${m[1]!.trim()}`, label: `Log a call: ${m[1]!.trim()}` };
  if ((m = /^(?:add|task|todo)\s+(.+)$/i.exec(s))) return { kind: "capture", line: m[1]!.trim(), label: `Add task “${m[1]!.trim()}”` };
  return null;
}

/** Why a command that looks like one found nothing to do (shown under "No results"), or null. */
export function commandHint(input: string, tasks: TaskRef[], when: WhenResolver = () => undefined, capped = false): string | null {
  const noTask = (name: string) => (capped ? `No match for “${name}” among the newest 1000 open tasks. Search for its name on its own (without the command) and open it.` : `No open task matches “${name}”.`);
  const s = input.trim();
  let m: RegExpExecArray | null;
  if ((m = CLEAR_DUE_RE.exec(s))) return findTask(m[1]!, tasks) ? null : noTask(m[1]!.trim());
  if ((m = MOVE_RE.exec(s))) {
    const phrase = m[2]!.trim();
    const w = when(phrase);
    if (!findTask(m[1]!, tasks)) return noTask(m[1]!.trim());
    if (w === null) return `“${phrase}” is not a day or time I know. Try tomorrow, fri, next week, dec 15, 2pm or eod.`;
    return null;
  }
  if ((m = /^(?:due|deadline)\s+(.+)$/i.exec(s))) {
    const cands = tails(m[1]!);
    if (cands.some((c) => when(c.phrase) === undefined)) return null; // still being read
    if (!cands.some((c) => findTask(c.name, tasks))) return `${noTask(m[1]!.trim())} Try: due <task> fri.`;
    return "I could not read a day at the end. Try: due <task> fri, due <task> dec 15 or due <task> eow.";
  }
  return null;
}
