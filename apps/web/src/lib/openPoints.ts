import type { NotePoints, OpenPoint, OpenPoints } from "./types";

/** How the list of open points (B-121) is filtered and grouped. */

export type GroupBy = "note" | "person" | "project";

export interface Line {
  key: string;
  note: NotePoints;
  point: OpenPoint;
}

export interface Group {
  key: string;
  name: string;
  /** Set when the group is one note. */
  noteId?: string;
  lines: Line[];
}

export const OLD_DAYS = 90;
export const isOld = (updated: string, now = Date.now()) => now - Date.parse(updated) > OLD_DAYS * 86_400_000;

/** The notes with the lines that have every typed word, in the line, its heading, the note's title, a person or the project. */
export function matching(data: OpenPoints, text: string): NotePoints[] {
  const words = text.toLowerCase().split(/\s+/).filter(Boolean);
  if (!words.length) return data.notes;
  return data.notes.flatMap((n) => {
    const points = n.points.filter((p) => {
      const hay = [p.text, p.heading, n.title, ...p.people.map((id) => data.people[id]), n.project_id ? data.projects[n.project_id] : ""].join(" ").toLowerCase();
      return words.every((w) => hay.includes(w));
    });
    return points.length ? [{ ...n, points }] : [];
  });
}

/** Groups in the order their first (newest) note comes; "No person" and "No project" last. A line about two people is under both. */
export function groupPoints(data: OpenPoints, notes: NotePoints[], by: GroupBy): Group[] {
  const groups = new Map<string, Group>();
  const rest: Group = { key: "", name: by === "person" ? "No person" : "No project", lines: [] };
  const add = (key: string, name: string, line: Line, noteId?: string) => {
    let g = groups.get(key);
    if (!g) groups.set(key, (g = { key, name, noteId, lines: [] }));
    g.lines.push(by === "person" ? { ...line, key: `${key}:${line.key}` } : line);
  };
  for (const note of notes) {
    for (const point of note.points) {
      const line = { key: `${note.note_id}:${point.position}`, note, point };
      if (by === "note") add(note.note_id, note.title, line, note.note_id);
      else if (by === "project") {
        if (note.project_id) add(note.project_id, data.projects[note.project_id] ?? "Project", line);
        else rest.lines.push(line);
      } else if (!point.people.length) rest.lines.push(line);
      else for (const id of point.people) add(id, data.people[id] ?? "Person", line);
    }
  }
  return [...groups.values(), ...(rest.lines.length ? [rest] : [])];
}
