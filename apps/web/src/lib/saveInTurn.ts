import { useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import { errorText } from "./errors";
import { randomId } from "./noteSaver";
import { askBeforeLosing } from "./unsaved";

/**
 * Typing ahead of a slow save. A quick-add box clears at once and hands its text over here: the saves of one box run
 * one after the other, outside the component, so they go on when the page is left. Closing the tab asks first while
 * any are waiting, and a text that could not be saved is put back into its box or offered again in a message.
 */

let held = 0;
const ask = (e: BeforeUnloadEvent) => {
  e.preventDefault();
  e.returnValue = "";
};

/** Something typed is not saved yet: closing the tab asks first. Returns the release. */
export function holdUnload(): () => void {
  if (held++ === 0) window.addEventListener("beforeunload", ask);
  let done = false;
  return () => {
    if (done) return;
    done = true;
    if (--held === 0) window.removeEventListener("beforeunload", ask);
  };
}

/** The message for texts that could not be saved; it stays until it is dealt with. */
export function offerAgain(titles: string[], retry: () => void, id?: string) {
  toast.error(`Not saved: ${titles.map((t) => `“${t}”`).join(", ")}`, { ...(id ? { id } : {}), duration: Infinity, action: { label: "Try again", onClick: retry } });
}

/** The "Not saved" message of a box's text, to take it away once that text is sent or cleared from the box. */
const offers = new Map<string, string>();
let offered = 0;
const offerKey = (lane: string, text: string) => JSON.stringify([lane, text]);
function withdraw(lane: string, text: string) {
  const id = offers.get(offerKey(lane, text));
  if (id === undefined) return;
  offers.delete(offerKey(lane, text));
  toast.dismiss(id);
}

const lanes = new Map<string, Promise<unknown>>();

export interface Save {
  /** One box, one lane: saves in a lane happen in the order typed. */
  lane: string;
  /** What was typed, for the message. */
  text: string;
  /** Resolves false (or rejects) when nothing was saved. */
  save: () => Promise<boolean | void>;
  /** Put the text back into its box; false when the box is gone or something else is in it by now. */
  putBack?: () => boolean;
}

export function saveInTurn(job: Save): Promise<boolean> {
  const release = holdUnload();
  const run = async () => {
    let ok = false;
    try {
      ok = (await job.save()) !== false;
    } catch (e) {
      toast.error(errorText(e));
    }
    if (!ok && !job.putBack?.()) {
      const id = `not-saved-${(offered += 1)}`; // a new id each time: a dismissed one would swallow the next
      offers.set(offerKey(job.lane, job.text), id);
      offerAgain([job.text], () => void saveInTurn({ ...job, putBack: undefined }), id);
    }
    release();
    return ok;
  };
  const before = lanes.get(job.lane);
  const next = before ? before.then(run) : run();
  lanes.set(job.lane, next);
  void next.finally(() => lanes.get(job.lane) === next && lanes.delete(job.lane));
  return next;
}

/** For `putBack`: the text goes back into a box that is still on screen and empty. */
export function useGiveBack(value: string, set: (v: string) => void): (text: string) => () => boolean {
  const now = useRef(value);
  now.current = value;
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => void (mounted.current = false);
  }, []);
  return (text) => () => {
    if (!mounted.current || now.current) return false;
    now.current = text;
    set(text);
    return true;
  };
}

/**
 * Text that was put back into a quick-add box after its save failed. It is kept in this browser until it is saved or
 * cleared, so it is still in its box after the page was left or reloaded. Several failed texts of one box wait in line:
 * the box shows the first, and the next when that one is saved or cleared.
 */
const DRAFT = "ppos:draft:";
/** A box on screen: shows `next` in place of `of` (or of nothing). Text typed since is never replaced. */
type Box = (next: string, of: string) => boolean;
const boxes = new Map<string, Set<Box>>();

function parse(stored: string | null): string[] {
  try {
    const list: unknown = JSON.parse(stored ?? "[]");
    return Array.isArray(list) ? list.filter((x): x is string => typeof x === "string") : [];
  } catch {
    return [];
  }
}

/**
 * The key a text was sent with. It waits together with the text: sent again, also after a reload, the server knows it
 * and makes nothing twice (the first try may have arrived, and only its answer was lost).
 */
const KEYS = "ppos:draft-keys";
function sentKeys(): Record<string, string> {
  try {
    const all: unknown = JSON.parse(window.localStorage.getItem(KEYS) ?? "{}");
    return all && typeof all === "object" ? (all as Record<string, string>) : {};
  } catch {
    return {};
  }
}
function setSentKey(box: string, text: string, sent: string | null) {
  const all = sentKeys();
  if (sent === null && !(offerKey(box, text) in all)) return;
  delete all[offerKey(box, text)];
  if (sent !== null) all[offerKey(box, text)] = sent;
  try {
    if (Object.keys(all).length) window.localStorage.setItem(KEYS, JSON.stringify(all));
    else window.localStorage.removeItem(KEYS);
  } catch {
    /* storage blocked: a repeat after a reload is a new one */
  }
}
/** For a text that is about to be sent: the key of its first try, or a new one. Read it before the box is cleared. */
export const sendKey = (box: string, text: string): string => sentKeys()[offerKey(box, text)] ?? randomId();

export function readDrafts(key: string): string[] {
  try {
    return parse(window.localStorage.getItem(DRAFT + key));
  } catch {
    return [];
  }
}

/** Rows whose waiting text this browser could not keep: it is only on the page. */
const notKept = new Set<string>();
let asking = false;
function markNotKept(key: string) {
  notKept.add(key);
  if (asking) return;
  asking = true;
  askBeforeLosing(() => [...notKept].some((k) => boxes.get(k)?.size));
}

function writeDrafts(key: string, list: string[]) {
  for (const text of readDrafts(key))
    if (!list.includes(text)) {
      withdraw(key, text);
      setSentKey(key, text, null); // sent, cleared or changed: another text is another task
    }
  try {
    if (list.length) window.localStorage.setItem(DRAFT + key, JSON.stringify(list));
    else window.localStorage.removeItem(DRAFT + key);
    notKept.delete(key);
  } catch {
    markNotKept(key); // the box still shows it
  }
}

/** Keep a text that failed. Returns whether a box on screen shows it now. */
export function putDraft(key: string, text: string, sent?: string): boolean {
  const list = readDrafts(key);
  if (!list.includes(text)) writeDrafts(key, [...list, text]);
  if (sent) setSentKey(key, text, sent);
  const first = readDrafts(key)[0] ?? text; // storage blocked: the text itself
  let shows = false;
  boxes.get(key)?.forEach((show) => (shows = show(first, first) || shows));
  return first === text && shows;
}

/** It was saved after all ("Try again"): forget it. */
export function dropDraft(key: string, text: string) {
  const list = readDrafts(key);
  if (!list.includes(text)) return;
  writeDrafts(key, list.filter((x) => x !== text));
  boxes.get(key)?.forEach((show) => show(readDrafts(key)[0] ?? "", text));
}

/**
 * What one box holds. `draft` is the waiting text the box was really given (on mount, by a failed save, or next in line):
 * only that one is edited or removed with the box, never a waiting text that merely reads the same as what was typed.
 */
export interface BoxState {
  text: string;
  draft: string | null;
}

/** The box as it is when it is given the first waiting text (or nothing). */
export const given = (key: string, typed = ""): BoxState => {
  const first = typed ? undefined : readDrafts(key)[0];
  return { text: first ?? typed, draft: first ?? null };
};

/** The person changed the box to `v` (empty also: it was sent). */
export function typedInBox(key: string, box: BoxState, v: string): BoxState {
  if (!v) notKept.delete(key); // sent or cleared
  const list = readDrafts(key);
  const at = box.draft === null ? -1 : list.indexOf(box.draft);
  if (at < 0) return v ? { text: v, draft: null } : given(key);
  list.splice(at, 1, ...(v ? [v] : []));
  writeDrafts(key, list);
  return v ? { text: v, draft: v } : given(key);
}

/** The text of a quick-add box whose failed text survives leaving the page. */
export function useDraft(key: string): [string, (v: string) => void] {
  const [value, setValue] = useState(() => given(key).text);
  const box = useRef<BoxState | null>(null);
  box.current ??= given(key);
  const show = (next: BoxState) => {
    box.current = next;
    setValue(next.text);
  };
  const keyed = useRef(key);
  useEffect(() => {
    // the box now stands for another list (the next day, another project): a failed text stays with its own, only text
    // that was just typed moves along
    const moved = keyed.current !== key;
    keyed.current = key;
    const now = box.current!;
    show(moved ? given(key, now.draft === null ? now.text : "") : now.text ? now : given(key));
    const put: Box = (next, of) => {
      const { text } = box.current!;
      if (text && text !== of) return false; // text typed since is never replaced
      show({ text: next, draft: next || null });
      return true;
    };
    const set = boxes.get(key) ?? new Set<Box>();
    boxes.set(key, set.add(put));
    // another window sent or cleared the text this box was given: it is not offered twice
    const elsewhere = (e: StorageEvent) => {
      if (e.key !== DRAFT + key) return;
      const before = parse(e.oldValue);
      const left = parse(e.newValue);
      for (const text of before) if (!left.includes(text)) withdraw(key, text);
      const { draft } = box.current!;
      if (draft !== null && before.includes(draft) && !left.includes(draft)) show(given(key));
    };
    window.addEventListener("storage", elsewhere);
    return () => {
      set.delete(put);
      window.removeEventListener("storage", elsewhere);
    };
  }, [key]); // eslint-disable-line react-hooks/exhaustive-deps
  return [value, (v: string) => show(typedInBox(key, box.current!, v))];
}
