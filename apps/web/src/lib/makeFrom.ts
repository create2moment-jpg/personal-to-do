/** "Turn into": a piece of typed text becomes a note, a task or a Prompt Book page. Used by the Scratchpad and the small window. */
import type { QueryClient } from "@tanstack/react-query";
import { api } from "./api";
import { invalidateTasks } from "./queries";

export type MakeKind = "note" | "task" | "prompt";
export const MADE: Record<MakeKind, string> = { note: "Note made", task: "Task made", prompt: "Added to the Prompt Book" };

/** First line = title, the rest = description (empty lines at the top are skipped). */
export function splitTitle(text: string): { title: string; rest: string } {
  const t = text.replace(/^\s*\n/, "");
  const nl = t.indexOf("\n");
  const first = (nl < 0 ? t : t.slice(0, nl)).trim();
  return { title: first.slice(0, 200) || "Scratch", rest: nl < 0 ? "" : t.slice(nl + 1).replace(/^\n+/, "") };
}

/** Returns the new item's id. `name` = the title to use when the text has none of its own (a note being turned into a task). */
export async function makeFrom(kind: MakeKind, text: string, qc: QueryClient, name?: string): Promise<string> {
  const { title, rest } = name === undefined ? splitTitle(text) : { title: name.slice(0, 200) || "Untitled", rest: text };
  if (kind === "note") {
    const n = await api.createNote({ title, body: rest, kind: "general" });
    void qc.invalidateQueries({ queryKey: ["notes"] });
    return n.id;
  }
  if (kind === "task") {
    const t = await api.createTask({ title, description: rest });
    invalidateTasks(qc);
    return t.id;
  }
  const books = await api.books();
  const book = books[0] ?? (await api.createBook({ title: "Prompt Book" }));
  const page = await api.createNode({ book_id: book.id, kind: "page", title, body: text });
  void qc.invalidateQueries({ predicate: (q) => String(q.queryKey[0]).startsWith("book") });
  return page.id;
}
