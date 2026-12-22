import { useQuery, useQueryClient } from "@tanstack/react-query";
import { LayoutDashboard, Loader2, Lock, Upload } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import { api } from "../../lib/api";
import { useUi } from "../../lib/ui-store";
import { relativeTime } from "../../lib/util";
import { DeletedBoards } from "../boardTrash";
import { EmptyState } from "../primitives";

export function BoardList() {
  const ui = useUi();
  const qc = useQueryClient();
  // another window may have made, deleted or restored boards: look again now and then, and whenever this window gets focus
  const { data: boardsData } = useQuery({ queryKey: ["boards"], queryFn: api.boards, staleTime: 0, refetchOnMount: "always", refetchInterval: () => (document.visibilityState === "visible" ? 8000 : false) });
  const boards = boardsData ?? [];
  useEffect(() => {
    const again = () => {
      for (const k of ["boards", "board-trash"]) void qc.invalidateQueries({ queryKey: [k] });
    };
    window.addEventListener("focus", again);
    document.addEventListener("visibilitychange", again);
    return () => {
      window.removeEventListener("focus", again);
      document.removeEventListener("visibilitychange", again);
    };
  }, [qc]);
  const { data: templates = {} } = useQuery({ queryKey: ["board-templates"], queryFn: api.boardTemplates, staleTime: Infinity });
  const create = async (template: string) => {
    // a blank board gets a name that looks like a name ("Untitled board 3"), selected so typing replaces it
    const b = await api.createBoard(template === "blank" ? { template, title: `Untitled board ${boards.length + 1}` } : { template });
    try {
      sessionStorage.setItem("ppos-board-new", b.id);
    } catch {
      /* only used to select the title */
    }
    void qc.invalidateQueries({ queryKey: ["boards"] });
    ui.navigate("boards", b.id);
  };
  const importInput = useRef<HTMLInputElement>(null);
  const [importing, setImporting] = useState(false);
  const importFile = async (f: File) => {
    setImporting(true);
    try {
      const r = await api.importBoard(f);
      void qc.invalidateQueries({ queryKey: ["boards"] });
      toast.success(`Imported ${r.imported} item${r.imported === 1 ? "" : "s"} from ${r.source}`, {
        description: r.skipped ? `${r.skipped} item(s) such as images or embeds could not be brought over.` : undefined,
      });
      ui.navigate("boards", r.board.id);
    } catch (e) {
      toast.error("Could not import", { description: (e as Error).message, duration: 15_000 });
    } finally {
      setImporting(false);
    }
  };
  return (
    <div className="page">
      <header className="page-head">
        <div>
          <h1 className="page-title">Boards</h1>
          <div className="page-sub">Whiteboards for thinking visually: sticky notes, shapes, frames, arrows — and live cards for your tasks and notes.</div>
        </div>
      </header>
      <div className="section-label">Start a board</div>
      <div className="board-templates">
        {Object.entries(templates).map(([id, name]) => (
          <button key={id} className="card board-template" onClick={() => void create(id)}>
            <LayoutDashboard size={18} />
            <span>{name}</span>
          </button>
        ))}
        <button className="card board-template" disabled={importing} onClick={() => importInput.current?.click()} title="Miro: CSV export of stickies or cards, board JSON, or a .rtb backup (when readable)">
          {importing ? <Loader2 size={18} className="spin" /> : <Upload size={18} />}
          <span>Import from Miro</span>
        </button>
        <input
          ref={importInput}
          type="file"
          hidden
          accept=".csv,.json,.rtb,.zip"
          aria-label="Import a Miro file"
          onChange={(e) => {
            const f = e.target.files?.[0];
            e.target.value = "";
            if (f) void importFile(f);
          }}
        />
      </div>
      <div className="section-label" style={{ marginTop: 22 }}>
        Your boards
      </div>
      {boards.length === 0 ? (
        <EmptyState icon={LayoutDashboard} title="No boards yet">
          Pick a template above. Everything stays on this machine.
        </EmptyState>
      ) : (
        <div className="board-grid">
          {boards.map((b) => (
            <button key={b.id} className="card board-tile" onClick={() => ui.navigate("boards", b.id)}>
              <strong>
                {b.locked && <Lock size={13} aria-label="Locked" />} {b.emoji ? `${b.emoji} ` : ""}
                {b.title}
              </strong>
              <span className="faint">
                {b.item_count} item{b.item_count === 1 ? "" : "s"} · edited {relativeTime(b.updated_at)}
              </span>
            </button>
          ))}
        </div>
      )}
      <DeletedBoards />
    </div>
  );
}
