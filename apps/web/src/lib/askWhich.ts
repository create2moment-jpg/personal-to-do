import { toast } from "sonner";

const SHOWN = 300;
/** Where they begin to differ is what a long text is recognised by. */
function excerpt(text: string, other: string): string {
  const flat = text.replace(/\s+/g, " ").trim();
  if (flat.length <= SHOWN) return flat;
  const there = other.replace(/\s+/g, " ").trim();
  let at = 0;
  while (at < flat.length && flat[at] === there[at]) at += 1;
  const from = Math.max(0, Math.min(at - 60, flat.length - SHOWN));
  return `${from ? "…" : ""}${flat.slice(from, from + SHOWN)}${from + SHOWN < flat.length ? "…" : ""}`;
}

/** What a kept text belongs to is gone. */
export function sayDeleted(label: string, toastId: string, text: string, discard: () => void): void {
  toast.error(`${label} not saved: it was deleted`, {
    id: toastId,
    duration: Infinity,
    description: `You typed “${excerpt(text, "")}”.`,
    action: { label: "Copy", onClick: () => void navigator.clipboard.writeText(text).catch(() => toast.error("Could not copy")) },
    cancel: { label: "Discard", onClick: discard },
  });
}

let asks = 0;

/** "It was changed elsewhere": nothing is sent until there is an answer. A question swiped away is asked again. */
export function askWhich(label: string, toastId: string, theirs: string, mine: string, choose: { mine: () => void; theirs: () => void }): void {
  toast.dismiss(toastId); // "not saved yet" gives way to the question
  let answered = false;
  const answer = (chosen: () => void) => () => {
    answered = true;
    chosen();
  };
  const put = () =>
    void toast.warning(`${label} ${/s$/i.test(label) ? "were" : "was"} changed elsewhere`, {
      id: `${toastId}-ask-${(asks += 1)}`, // a new id: a dismissed one would swallow it
      duration: Infinity,
      description: `There it is now “${excerpt(theirs, mine)}”. You typed “${excerpt(mine, theirs)}”.`,
      action: { label: "Use mine", onClick: answer(choose.mine) },
      cancel: { label: "Keep theirs", onClick: answer(choose.theirs) },
      onDismiss: () => void (answered || setTimeout(put, 300)),
    });
  put();
}
