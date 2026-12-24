/** Beside a board's name: the note it was drawn in, and that note's home. */
import { useQuery } from "@tanstack/react-query";
import { FileText } from "lucide-react";
import { api } from "../../lib/api";
import { useUi } from "../../lib/ui-store";

export function FromNote({ boardId }: { boardId: string }) {
  const ui = useUi();
  const { data } = useQuery({ queryKey: ["board-origin", boardId], queryFn: () => api.boardOrigin(boardId), staleTime: 30_000, retry: false });
  const from = data?.origin;
  if (!from) return null;
  return (
    <button type="button" className="btn sm ghost from-note" title={`Drawn in the note “${from.title}” (${from.home}). Open it.`} onClick={() => ui.navigate("notes", from.note_id)}>
      <FileText /> <span>{from.title}</span> <span className="faint">· {from.home}</span>
    </button>
  );
}
