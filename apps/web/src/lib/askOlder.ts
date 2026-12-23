import { toast } from "sonner";
import { askWhich } from "./askWhich";
import type { StoredNote } from "./noteRecover";
import { allSavers, type Changes, type Recoverable } from "./noteSaver";

const NAMES = { title: "title", kind: "type", tags: "tags", rating: "rating" } as const;
type Field = keyof typeof NAMES;

function words(field: Field, value: unknown): string {
  if (field === "tags") return (value as string[] | undefined)?.map((t) => `#${t}`).join(" ") || "no tags";
  return value === null || value === undefined || value === "" ? "none" : String(value);
}

/**
 * A title (kind, tags, rating) typed earlier, on a note or page that has another one by now: which one stays. It is kept
 * in this browser until there is an answer, also over a reload; the text that came with it is dealt with elsewhere.
 */
export function askOlder(
  r: Recoverable,
  id: string,
  stored: StoredNote,
  ask: Changes,
  write: { read: () => Promise<{ rev: number }>; save: (changes: Changes, rev: number) => Promise<unknown> },
  onShown?: (changes: Changes) => void,
): void {
  r.narrow(ask);
  const fields = (Object.keys(NAMES) as Field[]).filter((f) => ask[f] !== undefined);
  const list = (from: Changes) => (fields.length === 1 ? words(fields[0]!, from[fields[0]!]) : fields.map((f) => `${NAMES[f]}: ${words(f, from[f])}`).join(", "));
  const label = `The ${fields.map((f) => NAMES[f]).join(" and ")} of “${stored.title}”`;
  askWhich(label, `older:${r.key}`, list(stored), list(ask), {
    theirs: r.done,
    mine: () => {
      if (!r.kept()) return; // answered or discarded in another window
      const saver = allSavers().find((s) => s.noteId === id);
      onShown?.(ask);
      if (saver && saver.revision !== null) {
        saver.whenSaved(r.done);
        void saver.commit(ask);
        return;
      }
      void write
        .read()
        .then((now) => write.save(ask, now.rev))
        .then(r.done, () => {
          r.release(); // asked again the next time it opens
          toast.error(`${label} could not be saved`, { description: "It is kept in this browser. Open it again to retry." });
        });
    },
  });
}
