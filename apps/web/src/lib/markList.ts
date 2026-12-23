import type { Marks } from "./types";

/** How the list of marked lines (B-155) is filtered. */
export interface MarkFilter {
  kind: string; // "" for all
  person: string;
  meeting: string; // "*" for any meeting
  from: string; // YYYY-MM-DD
  to: string;
  done: boolean; // show what is done too
}
export const NO_FILTER: MarkFilter = { kind: "", person: "", meeting: "", from: "", to: "", done: false };

export function filterMarks(data: Marks, f: MarkFilter): Marks["notes"] {
  return data.notes.flatMap((n) => {
    if (f.meeting === "*" ? !n.meeting_id : f.meeting && n.meeting_id !== f.meeting) return [];
    if ((f.from && n.date < f.from) || (f.to && n.date > f.to)) return [];
    const lines = n.lines.filter((l) => {
      if (f.person && !l.people.includes(f.person)) return false;
      // of the marks that are asked for, one is still open (or done ones are wanted too)
      const asked = l.marks.filter((m) => !f.kind || m.kind === f.kind);
      return asked.length > 0 && (f.done || asked.some((m) => !m.done));
    });
    return lines.length ? [{ ...n, lines }] : [];
  });
}
