import { lockWasClosed } from "./lockOrder";

/**
 * "Something was locked": said once, heard by this window and every other window of the app, so that no readable copy of
 * the text is written from then on. A small module of its own, for notes, boards and anything else that holds text.
 */
export type LockSignal = { type: "item-locked"; kind: "note" | "board"; id: string } | { type: "lock-closed" };

const listeners = new Set<(s: LockSignal) => void>();
const heard = (s: LockSignal) => {
  if (s.type === "lock-closed") lockWasClosed();
  listeners.forEach((f) => f(s));
};
let channel: BroadcastChannel | null | undefined;
function open(): BroadcastChannel | null {
  if (channel !== undefined) return channel;
  try {
    channel = typeof BroadcastChannel === "undefined" ? null : new BroadcastChannel("ppos-lock");
    if (channel) channel.onmessage = (e: MessageEvent<LockSignal>) => heard(e.data);
  } catch {
    channel = null;
  }
  return channel;
}
export function onLockSignal(fn: (s: LockSignal) => void): () => void {
  open();
  listeners.add(fn);
  return () => void listeners.delete(fn);
}
export function sendLockSignal(s: LockSignal): void {
  heard(s); // a channel does not hear itself
  try {
    open()?.postMessage(s);
  } catch {
    /* a closed channel: other windows find out when they next read */
  }
}
