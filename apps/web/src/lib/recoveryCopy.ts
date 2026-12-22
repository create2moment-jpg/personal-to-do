import { useSyncExternalStore } from "react";
import { toast } from "sonner";
import { onUnlocked } from "./lock";

/**
 * Putting text typed here somewhere safe on the server (a copy of a note or page) can fail: offline, a refused or
 * aborted request. The text is never dropped then: the job keeps going with a growing delay (and at once when the
 * browser says it is back online or the person asks), the outbox entry stays where it is until the copy is stored,
 * and the note or page says so ("Saved" would be a lie while the text sits only in this browser).
 */
export interface KeepJob {
  /** One job per outbox entry or saver: starting the same one again joins the running one. */
  id: string;
  /** The note or page (its saver key) the text belongs to: its view shows the warning. */
  scope: string;
  /** Store the copy. Rejects when it could not be stored. */
  create: () => Promise<unknown>;
  /** Stop trying (e.g. an editor took the text back): the text stays where it is. */
  cancelled?: () => boolean;
  /** What to tell the person, e.g. "a new note". */
  what?: string;
}

const STEPS = [2000, 5000, 10_000, 30_000];
/** An answer that will not change by asking again (400–499; not "too early", "timeout" or "slow down"). */
function isRefusal(e: unknown): boolean {
  const s = (e as { status?: number } | null)?.status;
  return s !== undefined && s >= 400 && s < 500 && s !== 408 && s !== 423 && s !== 425 && s !== 429; // 423: the lock is closed, so wait
}
interface Running {
  scope: string;
  attempt: () => void;
  done: Promise<boolean>;
}
const running = new Map<string, Running>();
const listeners = new Set<() => void>();
let failing = new Map<string, number>(); // scope -> number of jobs that have failed at least once and are retrying
const emit = () => listeners.forEach((f) => f());
const subscribe = (f: () => void) => {
  listeners.add(f);
  return () => void listeners.delete(f);
};
const counts = new Map<string, Set<string>>();
const setFailing = (job: KeepJob, on: boolean) => {
  const set = counts.get(job.scope) ?? new Set<string>();
  const before = set.size;
  if (on) set.add(job.id);
  else set.delete(job.id);
  counts.set(job.scope, set);
  if (set.size !== before) {
    failing = new Map([...counts].map(([k, v]) => [k, v.size] as const));
    emit();
  }
};

let onlineHooked = false;
function hookOnline() {
  if (onlineHooked || typeof window === "undefined") return;
  onlineHooked = true;
  window.addEventListener("online", () => retryKeeping());
  onUnlocked(() => retryKeeping());
}

/** Retry every failing job now (or those of one note/page): the browser is back online, or the person asked. */
export function retryKeeping(scope?: string) {
  for (const r of [...running.values()]) if (!scope || r.scope === scope) r.attempt();
}

/** Resolves true once the copy is stored; false when the job was cancelled. Never gives up on its own. */
export function keepUntilStored(job: KeepJob): Promise<boolean> {
  const existing = running.get(job.id);
  if (existing) return existing.done;
  hookOnline();
  let timer: ReturnType<typeof setTimeout> | undefined;
  let failures = 0;
  let busy = false;
  let finish: (ok: boolean) => void = () => undefined;
  const done = new Promise<boolean>((res) => (finish = res));
  let over = false;
  const end = (ok: boolean) => {
    over = true;
    clearTimeout(timer);
    running.delete(job.id);
    setFailing(job, false);
    toast.dismiss(`keep:${job.id}`);
    finish(ok);
  };
  const attempt = () => {
    if (busy || over) return;
    clearTimeout(timer);
    if (job.cancelled?.()) return end(false);
    busy = true;
    job
      .create()
      .then(() => end(true))
      .catch((e: unknown) => {
        busy = false;
        if (over) return;
        if (job.cancelled?.()) return end(false);
        failures++;
        if (isRefusal(e)) {
          // the server will say the same every time (a refused request, not a connection that is down): trying on its own again would never end
          setFailing(job, true);
          toast.error(`Couldn’t save your text as ${job.what ?? "a copy"}`, {
            id: `keep:${job.id}`,
            description: `${e instanceof Error && e.message ? `${e.message}. ` : ""}It is kept in this browser; use “Retry now” on the page, or open it again.`,
            duration: 15_000,
          });
          return;
        }
        if (failures === 1) {
          setFailing(job, true);
          toast.error(`Couldn’t save your text as ${job.what ?? "a copy"} yet`, {
            id: `keep:${job.id}`,
            description:
              (e as { status?: number } | null)?.status === 423
                ? "The note is locked. Your text is kept and is saved, locked, once you unlock."
                : "It is kept in this browser and will be tried again — keep this page open, or reopen it when you are back online.",
            duration: 15_000,
          });
        }
        timer = setTimeout(attempt, STEPS[Math.min(failures - 1, STEPS.length - 1)]);
      });
  };
  running.set(job.id, { scope: job.scope, attempt, done });
  attempt();
  return done;
}

/** True while text of this note or page waits only in this browser because its copy could not be stored yet. */
export function useKeepFailing(scope: string): boolean {
  return useSyncExternalStore(subscribe, () => (failing.get(scope) ?? 0) > 0);
}

/** Ask a note or page that is already open to look for text left for it again (the recovery panel's "Open"). */
export const RECOVER_EVENT = "ppos:recover";
export function requestRecovery(scope: string) {
  retryKeeping(scope);
  if (typeof window !== "undefined") window.dispatchEvent(new CustomEvent(RECOVER_EVENT, { detail: { scope } }));
}

/** A key that is the same for the same text: a copy request retried (its answer was lost) is not made twice, a later text is a new copy. */
export function copyKey(scope: string, ...parts: string[]): string {
  let a = 0xdeadbeef;
  let b = 0x41c6ce57;
  const text = [scope, ...parts].join("\u0000");
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i);
    a = Math.imul(a ^ c, 2654435761);
    b = Math.imul(b ^ c, 1597334677);
  }
  a = Math.imul(a ^ (a >>> 16), 2246822507) ^ Math.imul(b ^ (b >>> 13), 3266489909);
  b = Math.imul(b ^ (b >>> 16), 2246822507) ^ Math.imul(a ^ (a >>> 13), 3266489909);
  return `ck-${text.length}-${(b >>> 0).toString(36)}${(a >>> 0).toString(36)}`;
}
