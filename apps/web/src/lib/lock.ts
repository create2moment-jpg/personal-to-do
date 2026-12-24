import { onLockSignal, sendLockSignal } from "./lockSignal";
import { useQuery, useQueryClient, type QueryClient } from "@tanstack/react-query";
import { useEffect, useRef } from "react";
import { api } from "./api";

export interface LockStatus {
  configured: boolean;
  unlocked: boolean;
  seconds_left: number;
  idle_minutes: number;
  idle_choices: number[];
  /** Pictures of what was locked before are being encrypted, once, in the background. */
  pictures_running?: boolean;
  pictures_encrypted?: number;
  /** When this was asked for (lib/lockOrder). */
  asked?: number;
  locked_notes?: string[];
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

/** Forget decrypted content held in the page's cache (after "Lock now" or the idle timeout). */
export function forgetLockedContent(qc: QueryClient) {
  sendLockSignal({ type: "lock-closed" });
  // reset (not just invalidate): drops decrypted data, and open views fetch again
  void qc.resetQueries({
    predicate: (q) => ["note", "versions", "board"].includes(String(q.queryKey[0])),
  });
  for (const k of ["notes", "boards", "note-connections", "lock"]) void qc.invalidateQueries({ queryKey: [k] });
}

// locked in another window of another browser, or over the API: no signal reaches this one by itself
let lockedBefore: Set<string> | null = null;
function noticeLocks(ids: string[]): void {
  const before = lockedBefore;
  lockedBefore = new Set(ids);
  if (before) for (const id of ids) if (!before.has(id)) sendLockSignal({ type: "item-locked", kind: "note", id });
}

const askIfOpen = (qc: QueryClient) => void (qc.getQueryData<LockStatus>(["lock"])?.unlocked && qc.invalidateQueries({ queryKey: ["lock"] }));
/** Asked often, also in a tab nobody looks at. What it finds about the lock is only passed on: `useLockStatus` asks itself and acts. */
export function useLocksElsewhere(onOpenOrClosed?: () => void) {
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ["locked-notes"], queryFn: api.lockStatus, refetchInterval: 3_000, refetchIntervalInBackground: true });
  useEffect(() => {
    if (q.data?.locked_notes) noticeLocks(q.data.locked_notes);
    // closed or opened elsewhere: only passed on
    if (q.data && q.data.unlocked !== qc.getQueryData<LockStatus>(["lock"])?.unlocked) void qc.invalidateQueries({ queryKey: ["lock"] });
  }, [q.data, qc]);
  useEffect(() => onOpenOrClosed?.(), [q.data?.unlocked]); // eslint-disable-line react-hooks/exhaustive-deps
  // closed in another window of this browser: what is open here goes at once, not at the next look
  useEffect(() => onLockSignal((s) => void (s.type === "lock-closed" && askIfOpen(qc))), [qc]);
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
