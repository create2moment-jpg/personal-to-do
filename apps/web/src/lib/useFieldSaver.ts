import { useCallback, useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import { FieldSaver, type FieldStore } from "./fieldSaver";
import type { SaveKeys } from "./api";
import { askWhich, sayDeleted } from "./askWhich";
import { UNDONE } from "./fieldMerge";
import { quiet, replaceFocusedText } from "./takeover";
import { askBeforeLosing, NOT_KEPT, registerFlush, registerUnsaved } from "./unsaved";

function browserStore(): FieldStore | null {
  try {
    return window.localStorage;
  } catch {
    return null;
  }
}

/** What the saver of a field talks to: the component on screen, or the last one that was. */
interface Live {
  opts: Options;
  show: (value: string, old?: string) => void;
}

/**
 * Savers of fields on screen, and of fields that were left with something unsaved: those go on until it is saved,
 * and their field takes them up again when it is back.
 */
const savers = new Map<string, { saver: FieldSaver; live: Live; shown: number }>();
let listening = false;
function listen(): void {
  if (listening) return;
  listening = true;
  const each = (fn: (s: FieldSaver) => unknown) => () =>
    savers.forEach((x, key) => {
      if (!x.shown && !x.saver.dirty) savers.delete(key);
      else void fn(x.saver);
    });
  const hide = each((s) => s.flush(true));
  const back = each((s) => (s.failing ? s.resume() : s.dirty && s.flush()));
  document.addEventListener("visibilitychange", () => (document.visibilityState === "hidden" ? hide() : back()));
  window.addEventListener("pagehide", hide);
  window.addEventListener("online", each((s) => s.resume()));
  const any = (fn: (s: FieldSaver) => boolean) => () => [...savers.values()].some((x) => fn(x.saver));
  registerUnsaved(any((s) => s.dirty));
  registerFlush(() => Promise.all([...savers.values()].map(({ saver: s }) => (s.failing ? s.retry() : s.dirty && s.flush()))));
  askBeforeLosing(any((s) => s.atRisk));
}

/**
 * A text field that saves itself and never loses what was typed (see fieldSaver.ts).
 * `server` is the text the server has (undefined while it loads). Returns the text to show, how to change it,
 * and `flush` to save at once (blur, before another action).
 */
/** "Failed to fetch" means nothing to a person. */
function friendlyError(e: unknown): string {
  const m = e instanceof Error ? e.message : String(e);
  return /failed to fetch|networkerror|load failed|network request failed/i.test(m) ? "you're offline, or Personal OS isn't running" : m;
}

interface Options {
  storageKey: string;
  label: string;
  server: string | undefined;
  send: (value: string, base: string, keepalive: boolean, keys: SaveKeys) => Promise<unknown>;
  fetchServer: () => Promise<string>;
  onSaved?: (value: string) => void;
  readOnly?: boolean;
  /** When the server refuses the text because the record is final (422): reopen it, so the text can be saved. */
  reopen?: () => Promise<unknown>;
  /** The most characters the server takes: when both texts together are longer, it is asked which one stays. */
  limit: number;
}

export function useFieldSaver(opts: Options) {
  const left = useRef(savers.get(opts.storageKey)); // left with something unsaved, and back now
  if (left.current && !left.current.saver.dirty) left.current = undefined;
  const [value, setValue] = useState(left.current?.saver.value ?? opts.server ?? "");
  const live = useRef<Live>(left.current?.live ?? { opts, show: setValue });
  live.current.opts = opts;
  /** The field itself (`ref` below): the only element whose caret is ever moved. */
  const element = useRef<HTMLTextAreaElement | null>(null);
  const attach = useCallback((el: HTMLTextAreaElement | null) => void (element.current = el), []);
  live.current.show = (v, old) => {
    if (old !== undefined) replaceFocusedText(element.current, old, v);
    setValue(v);
  };
  const optsRef = useRef({ get current() { return live.current.opts; } }).current;
  const saver = useRef<FieldSaver | null>(left.current?.saver ?? null);
  if (!saver.current) {
    const toastId = `field-${opts.storageKey}`;
    saver.current = new FieldSaver(
      {
        key: opts.storageKey,
        store: browserStore(),
        send: (v, b, k, keys) => optsRef.current.send(v, b, k, keys),
        keepBoth: true,
        limit: opts.limit,
        ask: (theirs, mine, choose) => askWhich(optsRef.current.label, toastId, theirs, mine, choose),
        fetchServer: () => optsRef.current.fetchServer(),
        onSaved: (v) => optsRef.current.onSaved?.(v),
        onValue: (v, old) => live.current.show(v, old),
        quiet,
        notify: (e) => {
          const label = optsRef.current.label;
          const reopen = optsRef.current.reopen;
          if (e.kind === "error") {
            const unsaved = saver.current!;
            if (e.status === 404) sayDeleted(label, toastId, unsaved.value, () => unsaved.discard());
            else if (e.status === 422 && reopen)
              toast.error(`${label} not saved: reopen the review to save it`, {
                id: toastId,
                duration: Infinity,
                closeButton: true,
                description: `The review is final. ${e.kept ? "What you typed is kept on this device." : NOT_KEPT}`,
                action: { label: "Reopen", onClick: () => void reopen().then(() => e.retry(), (err: unknown) => toast.error(friendlyError(err))) },
              });
            else
              toast.error(`${label} not saved yet: ${friendlyError(e.message)}`, {
                id: toastId,
                duration: Infinity,
                closeButton: true,
                description: e.kept ? "What you typed is kept on this device. It is sent again automatically, and as soon as you are back online." : NOT_KEPT,
                action: { label: "Retry", onClick: e.retry },
              });
          } else {
            // the error toast must not linger (sonner merges options by id): replace it with a fresh, short-lived one
            toast.dismiss(toastId);
            if (e.kind === "ok") toast.success(`${label} saved`, { id: `${toastId}-ok`, duration: 3000 });
            else if (e.kind === "conflict" && e.undone) toast.warning(`${label} ${UNDONE[e.undone]}`, { id: `${toastId}-c`, duration: 12_000, closeButton: true });
            else if (e.kind === "conflict") toast.warning(`${label} ${/s$/i.test(label) ? "were" : "was"} changed elsewhere — both texts are kept`, { id: `${toastId}-c`, duration: 12_000, closeButton: true, description: "Yours is under a “Conflict copy” line. Edit it down to what you want." });
            else toast(`Restored ${label.toLowerCase()} you typed earlier`, { id: `${toastId}-r`, duration: 6000, description: "It had not been saved." });
          }
        },
      },
      opts.server ?? "",
    );
  }
  const s = saver.current;

  // the server's text arrived (or changed): first time, bring back an unsaved copy; later, follow it when nothing of ours waits
  const first = useRef(!left.current);
  useEffect(() => {
    if (opts.server === undefined) return;
    if (first.current) {
      first.current = false;
      if (!s.recover(opts.server)) setValue(opts.server);
      return;
    }
    s.adopt(opts.server);
    setValue(s.value);
  }, [opts.server, s]);

  const { storageKey } = opts;
  useEffect(() => {
    listen();
    s.open();
    const mine = savers.get(storageKey);
    const entry = mine?.saver === s ? mine : { saver: s, live: live.current, shown: 0 };
    savers.set(storageKey, entry);
    entry.shown += 1;
    return () => {
      entry.shown -= 1;
      // leaving the screen: what is not saved goes on being sent, and is said or asked about, from any page
      void s.flush(true).then(() => (s.dirty && !s.failing ? s.flush() : undefined));
    };
  }, [s, storageKey]);

  return {
    ref: attach,
    value,
    change: (v: string) => {
      if (optsRef.current.readOnly) return;
      setValue(v);
      s.change(v);
    },
    flush: () => s.flush(),
    /** Set the text and save it now (a button wrote it). */
    setNow: (v: string) => {
      setValue(v);
      s.change(v);
      return s.flush();
    },
    saver: s,
  };
}
