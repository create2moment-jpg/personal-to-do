import { useEffect, useRef } from "react";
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
export function offerAgain(titles: string[], retry: () => void) {
  toast.error(`Not saved: ${titles.map((t) => `“${t}”`).join(", ")}`, { duration: Infinity, action: { label: "Try again", onClick: retry } });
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
    if (!ok && !job.putBack?.()) offerAgain([job.text], () => void saveInTurn({ ...job, putBack: undefined }));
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
