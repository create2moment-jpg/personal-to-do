/**
 * For an Undo that can take a while (the editor's save, the lock, the server): the pressed message is gone with the
 * click, so one is there at once and becomes the answer. For the first seconds it cannot be closed; after that it can,
 * and the answer comes back as a new message.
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

/** After this long the waiting message can be closed: it may cover something, and the answer may be far off. */
const CLOSABLE_AFTER = 8000;

/** `stays`: how long an answer that goes by itself is on screen. The toaster takes this from the first message only. */
export function sayAtOnce(waiting: string, stays = 4000) {
  let id = `at-work-${(n += 1)}`;
  let closed = false; // by the person, while it waited
  let now: { title: string; description?: string } = { title: waiting };
  const nothing = () => ({ id, description: undefined, action: undefined, cancel: undefined }); // an update keeps what it does not name
  let hide: Answer["action"];
  const atWork = () => void (closed || toast.loading(now.title, { ...nothing(), description: now.description, action: hide, duration: stays, dismissible: false, closeButton: false }));
  atWork();
  const later = setTimeout(() => {
    // a button of its own: the toaster's close button does nothing on a message that is still at work
    hide = { label: "Close", onClick: () => (closed = true) };
    atWork();
  }, CLOSABLE_AFTER);
  const answer = ({ forever, ...more }: Answer) => {
    clearTimeout(later);
    // a closed message would swallow what is sent under its id: the answer comes as a new one
    if (closed) id = `${id}-answer`;
    return { ...nothing(), ...more, duration: forever ? Infinity : stays, dismissible: true, closeButton: true };
  };
  return {
    /** Still at work, and something to tell about it; not said again once the message was closed. */
    still: (title: string, description: string) => ((now = { title, description }), atWork()),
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
