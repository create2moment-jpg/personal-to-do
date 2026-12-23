import { useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import { errorText } from "./errors";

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

export function readDrafts(key: string): string[] {
  try {
    return parse(window.localStorage.getItem(DRAFT + key));
  } catch {
    return [];
  }
}

function writeDrafts(key: string, list: string[]) {
  for (const text of readDrafts(key)) if (!list.includes(text)) withdraw(key, text);
  try {
    if (list.length) window.localStorage.setItem(DRAFT + key, JSON.stringify(list));
    else window.localStorage.removeItem(DRAFT + key);
  } catch {
    /* storage blocked: the box still shows it */
  }
}

/** Keep a text that failed. Returns whether a box on screen shows it now. */
export function putDraft(key: string, text: string): boolean {
  const list = readDrafts(key);
  if (!list.includes(text)) writeDrafts(key, [...list, text]);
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

/** The text of a quick-add box whose failed text survives leaving the page. */
export function useDraft(key: string): [string, (v: string) => void] {
  const [value, setValue] = useState(() => readDrafts(key)[0] ?? "");
  const shown = useRef(value);
  shown.current = value;
  const keyed = useRef(key);
  useEffect(() => {
    // the box now stands for another list (the next day, another project): a failed text stays with its own, only text
    // that was just typed moves along
    const old = keyed.current;
    keyed.current = key;
    const carried = old !== key && readDrafts(old).includes(shown.current) ? "" : shown.current;
    setValue((shown.current = carried || (readDrafts(key)[0] ?? "")));
    const box: Box = (next, of) => {
      if (shown.current && shown.current !== of) return false;
      shown.current = next;
      setValue(next);
      return true;
    };
    const set = boxes.get(key) ?? new Set<Box>();
    boxes.set(key, set.add(box));
    // another window sent or cleared the text shown here: it is not offered twice
    const elsewhere = (e: StorageEvent) => {
      if (e.key !== DRAFT + key) return;
      const before = parse(e.oldValue);
      const now = parse(e.newValue);
      for (const text of before) if (!now.includes(text)) withdraw(key, text);
      if (before.includes(shown.current) && !now.includes(shown.current)) setValue((shown.current = now[0] ?? ""));
    };
    window.addEventListener("storage", elsewhere);
    return () => {
      set.delete(box);
      window.removeEventListener("storage", elsewhere);
    };
  }, [key]);
  return [
    value,
    (v: string) => {
      const list = readDrafts(key);
      const at = list.indexOf(shown.current);
      shown.current = v;
      if (at < 0) return setValue((shown.current = v || (list[0] ?? "")));
      // the kept text is being changed, sent (emptied) or removed
      list.splice(at, 1, ...(v ? [v] : []));
      writeDrafts(key, list);
      setValue((shown.current = v || (list[0] ?? "")));
    },
  ];
}
