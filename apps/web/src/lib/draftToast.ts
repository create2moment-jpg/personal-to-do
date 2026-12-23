import { toast } from "sonner";
import type { ReviewDraft } from "../lib/types";
import { leftOutLocked } from "./leftOut";

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/** "Draft ready" without a green tick when something in it needs a look. */
export function draftReadyToast(d: ReviewDraft) {
  const kept = Object.values(d.sections).reduce((a, b) => a + (b?.length ?? 0), 0);
  const flagged = Object.keys(d.flags ?? {}).length;
  const note =
    (d.dropped.length ? `${d.dropped.length} left out — no valid source cited. ` : "") +
    (d.locked ? `${leftOutLocked(d.locked).trim()} ` : "") +
    "Each suggestion cites an item from your records — read each one against it before you use it.";
  if (flagged > 0) {
    toast.warning(`Draft ready: ${plural(kept, "suggestion")} — ${flagged === 1 ? "1 has" : `${flagged} have`} a number not found in the source`, { description: note });
  } else {
    toast(`Draft ready: ${plural(kept, "suggestion")}`, { description: note });
  }
}
