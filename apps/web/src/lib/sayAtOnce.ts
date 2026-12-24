/**
 * For an Undo that can take a while (the editor's save, the lock, the server): the pressed message is gone with the
 * click, so one is there at once and becomes the answer. It cannot be closed while it waits, or the answer would be
 * swallowed with it.
 */
import { toast } from "sonner";
import { errorStatus } from "./fieldSaver";

let n = 0;

export interface Answer {
  description?: string;
  action?: { label: string; onClick: () => void };
  cancel?: { label: string; onClick: () => void };
  /** Stays until it is closed: for a failure, or words that must be read. */
  forever?: boolean;
}

/** `stays`: how long an answer that goes by itself is on screen. The toaster takes this from the first message only. */
export function sayAtOnce(waiting: string, stays = 4000) {
  const id = `at-work-${(n += 1)}`;
  const nothing = { id, description: undefined, action: undefined, cancel: undefined }; // an update keeps what it does not name
  const atWork = { ...nothing, dismissible: false, closeButton: false };
  toast.loading(waiting, { ...atWork, duration: stays });
  const answer = ({ forever, ...more }: Answer) => ({ ...nothing, ...more, dismissible: true, closeButton: true, ...(forever ? { duration: Infinity } : {}) });
  return {
    /** Still at work, and something to tell about it. */
    still: (title: string, description: string) => void toast.loading(title, { ...atWork, description }),
    done: (title: string, more: Answer = {}) => void toast.success(title, answer(more)),
    warn: (title: string, more: Answer = {}) => void toast.warning(title, answer(more)),
    failed: (title: string, more: Answer = {}) => void toast.error(title, answer({ forever: true, ...more })),
  };
}

/** The call went out and no good answer came: what it was to do may be done, so nothing may say that it is not. */
export function answerLost(e: unknown): boolean {
  const status = errorStatus(e);
  return status === undefined || status >= 500;
}
