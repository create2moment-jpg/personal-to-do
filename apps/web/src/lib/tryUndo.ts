import { toast } from "sonner";
import { ApiError } from "./api";
import { errorText } from "./errors";

/** Could the same request work a moment later? Not when the app refused it (changed since, gone for good). */
export function worthAnotherTry(e: unknown): boolean {
  return !(e instanceof ApiError) || e.status >= 500 || [408, 423, 429].includes(e.status);
}

/** Take something back; when that fails, say why and offer it again: the first message with its Undo is gone by then. */
export function tryUndo(run: () => Promise<unknown>, what?: string): void {
  void run().catch((e: unknown) => sayUndoFailed(what ? `${what}: ${errorText(e)}` : errorText(e), e, () => tryUndo(run, what)));
}

export function sayUndoFailed(text: string, e: unknown, again: () => void): void {
  toast.error(text, againOption(e, again));
}

/** For a message of its own about an Undo that failed. */
export const againOption = (e: unknown, again: () => void) => (worthAnotherTry(e) ? { duration: 30_000, closeButton: true, action: { label: "Try again", onClick: again } } : {});

/** The same for several things at once: only what failed is said, and only that is tried again. `text`: for how many. */
export function undoEach<T>(items: readonly T[], run: (item: T) => Promise<unknown>, after: () => void, text: (failed: number) => string): void {
  void Promise.allSettled(items.map(run)).then((results) => {
    after();
    const bad = items.filter((_, i) => results[i]!.status === "rejected");
    const why = results.filter((r): r is PromiseRejectedResult => r.status === "rejected").map((r) => r.reason as unknown);
    if (bad.length) sayUndoFailed(text(bad.length), why.find(worthAnotherTry) ?? why[0], () => undoEach(bad, run, after, text));
  });
}
