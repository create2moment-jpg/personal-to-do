import { useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { api } from "../../lib/api";
import type { Note } from "../../lib/types";
import { useUi } from "../../lib/ui-store";
import { titleKey } from "../wikilink";

/** Open a note by title — or create it, like clicking an unresolved [[link]] in Obsidian. */
export function useOpenByTitle() {
  const ui = useUi();
  const qc = useQueryClient();
  return async (title: string, open?: (id: string) => void) => {
    const go = open ?? ((id: string) => ui.navigate("notes", id));
    if (title.toLowerCase().startsWith("board:")) {
      const name = title.slice(6).trim();
      const boards = qc.getQueryData<{ id: string; title: string; is_template?: boolean }[]>(["boards"]) ?? (await api.boards());
      const b = boards.find((x) => !x.is_template && titleKey(x.title) === titleKey(name));
      if (b) return ui.navigate("boards", b.id);
      toast.error(`No board called “${name}”`, { description: "Create it in Boards, or fix the link." });
      return;
    }
    // asked of the server now: a note made a moment ago (here or in another tab) is not in an older list
    const titles = await api.noteTitles().catch(() => qc.getQueryData<{ id: string; title: string }[]>(["note-titles"]) ?? []);
    const hit = titles.find((t) => titleKey(t.title) === titleKey(title));
    if (hit) return go(hit.id);
    if (!window.confirm(`There is no note called “${title}” yet. Create it?`)) return; // a click on a link must not make notes by accident
    let n: Note;
    try {
      n = await api.createNote({ title, kind: "general" });
    } catch (e) {
      return void toast.error(`Couldn’t create “${title}”`, { description: e instanceof Error ? e.message : undefined });
    }
    for (const k of ["notes", "note-titles", "note-graph", "note-connections"]) void qc.invalidateQueries({ queryKey: [k] });
    toast.success(`Created “${title}”`);
    go(n.id);
  };
}
