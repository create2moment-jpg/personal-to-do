/** Workspace time zone (from settings); "today" and clock times follow it. */
let workspaceTz: string | undefined;
const TZ_KEY = "ppos.tz";
export function setWorkspaceTimeZone(tz: string | undefined) {
  workspaceTz = tz;
  // remembered, so the next start knows "today" before the settings arrive
  if (tz)
    try {
      if (localStorage.getItem(TZ_KEY) !== tz) localStorage.setItem(TZ_KEY, tz);
    } catch {
      /* private window: not remembered */
    }
}
/** The last workspace zone this browser saw (a valid zone name), or undefined on a first run. */
export function cachedTimeZone(): string | undefined {
  try {
    const z = localStorage.getItem(TZ_KEY);
    if (z) {
      new Intl.DateTimeFormat("en-CA", { timeZone: z });
      return z;
    }
  } catch {
    /* no storage or a bad name */
  }
  return undefined;
}
export function getWorkspaceTimeZone(): string {
  return workspaceTz ?? Intl.DateTimeFormat().resolvedOptions().timeZone;
}

/**
 * Building a formatter costs far more than using one, and lists ask for a date for every row: each kind is built once
 * per time zone and browser language, so a change of either is followed at once.
 */
const formatters = new Map<string, Intl.DateTimeFormat>();
function zoned(locale: string | undefined, options: Intl.DateTimeFormatOptions): Intl.DateTimeFormat {
  const timeZone = getWorkspaceTimeZone();
  const key = `${timeZone}|${locale ?? (typeof navigator === "undefined" ? "" : navigator.language)}|${Object.values(options).join()}`;
  let f = formatters.get(key);
  if (!f) formatters.set(key, (f = new Intl.DateTimeFormat(locale, { timeZone, ...options })));
  return f;
}

/** Calendar date (YYYY-MM-DD) of an instant in the workspace time zone. */
export function isoDay(d: Date = new Date()): string {
  return zoned("en-CA", { year: "numeric", month: "2-digit", day: "2-digit" }).format(d); // en-CA formats as YYYY-MM-DD
}

/** Pure calendar arithmetic on YYYY-MM-DD strings (no time zone involved). */
export function addDays(iso: string, n: number): string {
  const [y, m, d] = iso.split("-").map(Number) as [number, number, number];
  const dt = new Date(Date.UTC(y, m - 1, d + n));
  return dt.toISOString().slice(0, 10);
}

export function mondayOf(iso: string): string {
  const [y, m, d] = iso.split("-").map(Number) as [number, number, number];
  const wd = (new Date(Date.UTC(y, m - 1, d)).getUTCDay() + 6) % 7;
  return addDays(iso, -wd);
}

/** Clock time (HH:MM) of an instant in the workspace time zone. */
export function clockTime(isoTs: string | Date): string {
  const d = typeof isoTs === "string" ? new Date(isoTs) : isoTs;
  return zoned(undefined, { hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(d);
}

/** Build an ISO instant from a local date + HH:MM in the workspace zone. */
export function zonedInstant(day: string, hhmm: string): string {
  const [y, m, d] = day.split("-").map(Number) as [number, number, number];
  const [hh, mm] = hhmm.split(":").map(Number) as [number, number];
  const guess = Date.UTC(y, m - 1, d, hh, mm);
  const offset = tzOffsetMinutes(new Date(guess));
  return new Date(guess - offset * 60_000).toISOString();
}

function tzOffsetMinutes(at: Date): number {
  const f = zoned("en-US", { hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit" });
  const p = Object.fromEntries(f.formatToParts(at).map((x) => [x.type, x.value]));
  const asUtc = Date.UTC(Number(p.year), Number(p.month) - 1, Number(p.day), Number(p.hour), Number(p.minute));
  return Math.round((asUtc - at.getTime()) / 60_000);
}

export function formatMinutes(min: number | null | undefined): string {
  if (min === null || min === undefined) return "–";
  const h = Math.floor(min / 60);
  const m = min % 60;
  if (h && m) return `${h}h ${m}m`;
  return h ? `${h}h` : `${m}m`;
}

export function prettyDay(iso: string): string {
  const [y, m, d] = iso.split("-").map(Number) as [number, number, number];
  return new Date(y, m - 1, d, 12).toLocaleDateString(undefined, {
    weekday: "long",
    month: "short",
    day: "numeric",
  });
}

/** Debounce that also exposes flush() so pending autosaves are never dropped. */
export function debounce<A extends unknown[]>(fn: (...args: A) => void, ms: number) {
  let timer: ReturnType<typeof setTimeout> | undefined;
  let lastArgs: A | undefined;
  const run = (...args: A) => {
    lastArgs = args;
    clearTimeout(timer);
    timer = setTimeout(() => {
      timer = undefined;
      fn(...args);
    }, ms);
  };
  run.flush = () => {
    if (timer !== undefined && lastArgs) {
      clearTimeout(timer);
      timer = undefined;
      fn(...lastArgs);
    }
  };
  return run;
}

export function isTypingTarget(el: EventTarget | null): boolean {
  if (!(el instanceof HTMLElement)) return false;
  return el.isContentEditable || ["INPUT", "TEXTAREA", "SELECT"].includes(el.tagName);
}

function workspaceClock(d: Date): [number, number] {
  const parts = zoned("en-US", { hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).formatToParts(d);
  const get = (t: string) => Number(parts.find((p) => p.type === t)?.value ?? 0);
  return [get("hour") % 24, get("minute")];
}

/** Hour of day (0-23) of an instant in the workspace time zone. */
export function workspaceHour(d: Date = new Date()): number {
  return workspaceClock(d)[0];
}

/** Minutes since midnight of an instant in the workspace time zone. */
export function workspaceMinutes(d: Date = new Date()): number {
  const [h, m] = workspaceClock(d);
  return h * 60 + m;
}

/** A local-midnight Date for a YYYY-MM-DD string (for code that reads local date parts). */
export function dateFromIso(iso: string): Date {
  const [y, m, d] = iso.split("-").map(Number) as [number, number, number];
  return new Date(y, m - 1, d);
}

/** The first workday after `day` (weekday numbers: Mon = 0); tomorrow if none is set. */
export function nextWorkday(day: string, workdays: number[]): string {
  for (let i = 1; i <= 7; i++) {
    const c = addDays(day, i);
    if (workdays.includes((new Date(`${c}T12:00:00Z`).getUTCDay() + 6) % 7)) return c;
  }
  return addDays(day, 1);
}

export function greeting(d: Date = new Date()): string {
  const h = workspaceHour(d);
  if (h < 5) return "Working late";
  if (h < 12) return "Good morning";
  if (h < 17) return "Good afternoon";
  return "Good evening";
}

export function greetingEmoji(d: Date = new Date()): string {
  const h = workspaceHour(d);
  return h < 5 ? "🌙" : h < 12 ? "☀️" : h < 17 ? "🌤️" : "🌆";
}

const WEEKDAY_SHORT = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const MONTH_SHORT = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

/** The one way a day is written in toasts and chips: "Thu 10 Dec" (the year only when it is not this one). */
export function friendlyDate(iso: string, today: string = isoDay()): string {
  const [y, m, d] = iso.split("-").map(Number) as [number, number, number];
  const wd = WEEKDAY_SHORT[new Date(Date.UTC(y, m - 1, d)).getUTCDay()]!;
  return `${wd} ${d} ${MONTH_SHORT[m - 1]}${String(y) === today.slice(0, 4) ? "" : ` ${y}`}`;
}

export function relativeDay(iso: string, today: string = isoDay()): string {
  if (iso === today) return "Today";
  if (iso === addDays(today, 1)) return "Tomorrow";
  if (iso === addDays(today, -1)) return "Yesterday";
  return friendlyDate(iso, today);
}

export function relativeTime(isoTs: string, now: number = Date.now()): string {
  const diff = (now - new Date(isoTs).getTime()) / 1000;
  if (diff < 45) return "just now";
  if (diff < 3600) return `${Math.round(diff / 60)}m ago`;
  if (diff < 86400) return `${Math.round(diff / 3600)}h ago`;
  if (diff < 86400 * 7) return `${Math.round(diff / 86400)}d ago`;
  return new Date(isoTs).toLocaleDateString(undefined, { month: "short", day: "numeric" });
}

/** Midpoint ordering so a drop never needs to renumber siblings. */
export function positionBetween(before: number | undefined, after: number | undefined): number {
  if (before === undefined && after === undefined) return 1;
  if (before === undefined) return (after as number) - 1;
  if (after === undefined) return before + 1;
  return (before + after) / 2;
}

export const cx = (...parts: (string | false | null | undefined)[]) => parts.filter(Boolean).join(" ");

export type DiffPart = { text: string; kind: "same" | "add" | "del" };

/** Word-level diff (LCS) for showing original vs. improved prompts. */
export function wordDiff(a: string, b: string): DiffPart[] {
  const A = a.split(/(\s+)/).filter(Boolean);
  const B = b.split(/(\s+)/).filter(Boolean);
  if (A.length * B.length > 400_000) return [{ text: a, kind: "del" }, { text: b, kind: "add" }];
  const dp: number[][] = Array.from({ length: A.length + 1 }, () => new Array<number>(B.length + 1).fill(0));
  for (let i = A.length - 1; i >= 0; i--)
    for (let j = B.length - 1; j >= 0; j--) dp[i]![j] = A[i] === B[j] ? dp[i + 1]![j + 1]! + 1 : Math.max(dp[i + 1]![j]!, dp[i]![j + 1]!);
  const out: DiffPart[] = [];
  const push = (text: string, kind: DiffPart["kind"]) => {
    const last = out[out.length - 1];
    if (last && last.kind === kind) last.text += text;
    else out.push({ text, kind });
  };
  let i = 0;
  let j = 0;
  while (i < A.length && j < B.length) {
    if (A[i] === B[j]) {
      push(A[i]!, "same");
      i++;
      j++;
    } else if (dp[i + 1]![j]! >= dp[i]![j + 1]!) push(A[i++]!, "del");
    else push(B[j++]!, "add");
  }
  while (i < A.length) push(A[i++]!, "del");
  while (j < B.length) push(B[j++]!, "add");
  return out;
}

/**
 * Parse a human duration into minutes: "50", "50m", "1h", "1h20", "1h 20m", "1.5h", "1:30", "90min".
 * Returns null for anything else (including 0 or more than 24 hours).
 */
export function parseDuration(input: string): number | null {
  const s = input.trim().toLowerCase().replace(/^~/, "").replace(/\s+/g, "");
  if (!s) return null;
  let m: RegExpExecArray | null;
  let minutes: number | null = null;
  if ((m = /^(\d{1,2}):(\d{2})$/.exec(s))) minutes = Number(m[1]) * 60 + Number(m[2]);
  else if ((m = /^(\d+(?:[.,]\d+)?)h(?:(\d{1,2})(?:m|min)?)?$/.exec(s))) minutes = Math.round(Number(m[1]!.replace(",", ".")) * 60) + Number(m[2] ?? 0);
  else if ((m = /^(\d{1,4})(?:m|min|mins)?$/.exec(s))) minutes = Number(m[1]);
  return minutes !== null && minutes > 0 && minutes <= 24 * 60 ? minutes : null;
}

/** Split "Write spec ~50m" into the title and its estimate. */
export function splitEstimate(text: string): { title: string; minutes: number | null } {
  const m = /^(.*\S)\s+~(\S+)$/.exec(text.trim());
  const minutes = m ? parseDuration(m[2]!) : null;
  return minutes !== null && m ? { title: m[1]!, minutes } : { title: text.trim(), minutes: null };
}
