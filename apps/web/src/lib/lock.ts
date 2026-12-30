import { forgetValuesOf } from "./blanks";
import type { LockStateOut } from "./api.gen";
import { onLockSignal, sendLockSignal } from "./lockSignal";
import { useQuery, useQueryClient, type Query, type QueryClient } from "@tanstack/react-query";
import { useEffect, useRef } from "react";
import { api } from "./api";
import { isSecretNote } from "./noteSaver";

export interface LockStatus extends LockStateOut {
  /** When this was asked for (lib/lockOrder). */
  asked?: number;
}

/** What to say after locking: pictures that something unlocked uses too stay as they are. */
export function lockedPicturesNote(open: number | undefined): string | undefined {
  if (!open) return undefined;
  return open === 1 ? "1 picture or file is also used in things that are not locked and stays readable." : `${open} pictures or files are also used in things that are not locked and stay readable.`;
}

/** After unlocking: how many pictures were encrypted in the background; 0 when there were none. */
export async function picturesEncrypted(before: number, wait = 1500): Promise<number> {
  for (let i = 0; i < 400; i++) {
    const s = await api.lockStatus().catch(() => null);
    if (s && !s.pictures_running) return Math.max(0, (s.pictures_encrypted ?? 0) - before);
    if (s && !s.unlocked) return 0;
    await new Promise((r) => setTimeout(r, wait));
  }
  return 0;
}

const ASK = "ppos-unlock-ask";
const DONE = "ppos-unlock-done";

/** Show the unlock (or first-time set-up) dialog; resolves true once unlocked. */
export function requestUnlock(reason?: string): Promise<boolean> {
  return new Promise((resolve) => {
    const done = (e: Event) => {
      window.removeEventListener(DONE, done);
      resolve((e as CustomEvent<boolean>).detail);
    };
    window.addEventListener(DONE, done);
    window.dispatchEvent(new CustomEvent(ASK, { detail: reason ?? "" }));
  });
}

/** Unlocked already? Otherwise ask. */
export async function ensureUnlocked(reason?: string): Promise<boolean> {
  const s = await api.lockStatus().catch(() => null);
  if (s?.unlocked) return true;
  return requestUnlock(reason);
}

export const onUnlockAsked = (fn: (reason: string) => void) => {
  const h = (e: Event) => fn((e as CustomEvent<string>).detail);
  window.addEventListener(ASK, h);
  return () => window.removeEventListener(ASK, h);
};
export const finishUnlock = (ok: boolean) => window.dispatchEvent(new CustomEvent(DONE, { detail: ok }));

const UNLOCKED = "ppos-unlocked";
export const onUnlocked = (fn: () => void) => {
  window.addEventListener(UNLOCKED, fn);
  return () => window.removeEventListener(UNLOCKED, fn);
};
export const announceUnlocked = () => window.dispatchEvent(new Event(UNLOCKED));

/** The queries that hold what a note or board says. */
const CONTENT = ["note", "versions", "note-props", "board", "picture-last", "dialogue"];
type NoteData = { id: string; locked?: boolean; sealed?: boolean };
type BoardData = { board: { locked?: boolean }; refs: Record<string, { locked?: boolean }> };

/** Is what this query holds certainly of nothing locked? Not knowing counts as locked. */
function surelyOpen(qc: QueryClient, q: Query, locked: Set<string>): boolean {
  const open = (n: NoteData | undefined) => !!n && n.locked === false && !n.sealed && !locked.has(n.id) && !isSecretNote(n.id);
  const [kind, id] = q.queryKey as [string, string?];
  if (kind === "versions" || kind === "note-props") return open(qc.getQueryData<NoteData>(["note", id]));
  if (kind !== "board") return open(q.state.data as NoteData | undefined);
  const b = q.state.data as BoardData | undefined;
  // a card of a note shows its words: one of a note that is locked (by now) takes the board's copy with it
  return !!b && b.board.locked === false && Object.entries(b.refs).every(([k, r]) => !k.startsWith("note:") || (!r.locked && !locked.has(k.slice(5)) && !isSecretNote(k.slice(5))));
}

/**
 * Forget decrypted content held in the page's cache (after "Lock now" or the idle timeout). Only what is locked, or may
 * be: an ordinary note that is being typed into stays as it is, with its cursor and undo.
 */
export function forgetLockedContent(qc: QueryClient) {
  sendLockSignal({ type: "lock-closed" });
  const locked = new Set([...(lockedBefore ?? []), ...["lock", "locked-notes"].flatMap((k) => qc.getQueryData<LockStatus>([k])?.locked_notes ?? [])]);
  const content = (q: Query) => CONTENT.includes(String(q.queryKey[0]));
  // decided before anything is reset: the versions of a note are judged by the note
  const kept = new Set(qc.getQueryCache().findAll({ predicate: (q) => content(q) && q.getObserversCount() > 0 && surelyOpen(qc, q, locked) }));
  // reset (not just invalidate): drops decrypted data, and open views fetch again
  void qc.resetQueries({ predicate: (q) => content(q) && !kept.has(q) });
  void qc.resetQueries({ queryKey: ["notes", "table"] }); // it holds the values of locked notes
  // what stays is read again, without leaving the screen: locked a moment ago elsewhere, it comes back sealed (or refused)
  void qc.invalidateQueries({ predicate: (q) => kept.has(q) }).then(() => qc.resetQueries({ predicate: (q) => kept.has(q) && q.queryKey[0] === "board" && q.state.status === "error" }));
  for (const k of ["notes", "boards", "note-connections", "lock"]) void qc.invalidateQueries({ queryKey: [k] });
}

// locked in another window of another browser, or over the API: no signal reaches this one by itself
let lockedBefore: Set<string> | null = null;
function noticeLocks(ids: string[]): void {
  forgetValuesOf(ids); // also one locked while no page was open
  const before = lockedBefore;
  lockedBefore = new Set(ids);
  if (before) for (const id of ids) if (!before.has(id)) sendLockSignal({ type: "item-locked", kind: "note", id });
}

/** Something here was refused or shown closed: the next look that finds the lock open is news, also when no look saw it shut. */
let foundShut = false;
export const lockFoundShut = () => void (foundShut = true);

const askIfOpen = (qc: QueryClient) => void (qc.getQueryData<LockStatus>(["lock"])?.unlocked && qc.invalidateQueries({ queryKey: ["lock"] }));
/** Asked often, also in a tab nobody looks at. What it finds about the lock is only passed on: `useLockStatus` asks itself and acts. */
export function useLocksElsewhere(onOpenOrClosed?: () => void) {
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ["locked-notes"], queryFn: api.lockStatus, refetchInterval: 3_000, refetchIntervalInBackground: true });
  // Opened elsewhere: this is the first this page hears of it, so what waited for the lock is stored and read now.
  useEffect(() => {
    if (!q.data) return;
    if (!q.data.unlocked) return void (foundShut = true);
    if (!foundShut) return;
    foundShut = false;
    for (const k of ["lock", "notes", "note", "boards"]) void qc.invalidateQueries({ queryKey: [k] });
    announceUnlocked();
  }, [q.dataUpdatedAt, qc]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    if (q.data?.locked_notes) noticeLocks(q.data.locked_notes);
    // closed or opened elsewhere: only passed on
    if (q.data && q.data.unlocked !== qc.getQueryData<LockStatus>(["lock"])?.unlocked) void qc.invalidateQueries({ queryKey: ["lock"] });
  }, [q.data, qc]);
  useEffect(() => onOpenOrClosed?.(), [q.data?.unlocked]); // eslint-disable-line react-hooks/exhaustive-deps
  // closed in another window of this browser: what is open here goes at once, not at the next look
  useEffect(() => onLockSignal((s) => void (s.type === "lock-closed" && askIfOpen(qc))), [qc]);
  useEffect(() => onLockSignal((s) => void (s.type === "item-locked" && s.kind === "note" && forgetValuesOf([s.id]))), []);
}

export function useLockStatus() {
  const qc = useQueryClient();
  const q = useQuery({
    queryKey: ["lock"],
    queryFn: api.lockStatus,
    refetchInterval: 15_000,
    staleTime: 5_000,
  });
  const was = useRef<boolean | undefined>(undefined);
  useEffect(() => {
    const now = q.data?.unlocked;
    if (was.current === true && now === false) forgetLockedContent(qc); // timed out on the server
    was.current = now;
  }, [q.data?.unlocked, qc]);
  // it may have closed while this page was not loaded: what was kept while it was open must not stay readable
  useEffect(() => {
    if (!q.data) return;
    try {
      if (q.data.unlocked) sessionStorage.setItem("ppos.lock-was-open", "1");
      else if (sessionStorage.getItem("ppos.lock-was-open")) {
        sessionStorage.removeItem("ppos.lock-was-open");
        sendLockSignal({ type: "lock-closed" });
      }
    } catch {
      /* no session storage: nothing was kept there either */
    }
  }, [q.data]);
  return q;
}
