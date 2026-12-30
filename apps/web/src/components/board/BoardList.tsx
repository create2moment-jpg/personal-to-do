import { useQuery, useQueryClient } from "@tanstack/react-query";
import { LayoutDashboard, Loader2, Lock, MoreHorizontal, Search, Star, Upload } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import { api } from "../../lib/api";
import type { BoardMeta, SketchItem } from "../../lib/board";
import { errorText } from "../../lib/errors";
import { destinations, HOMES_KEY, homesApi, homeName } from "../../lib/noteHomes";
import { useUi } from "../../lib/ui-store";
import { useFirstThen } from "../../lib/useFirstThen";
import { cx, relativeTime } from "../../lib/util";
import { DeletedBoards } from "../boardTrash";
import { Dialog, EmptyState } from "../primitives";
import { BarMenu } from "./BarMenu";
import { BoardSketch } from "./BoardSketch";
import { deleteBoardWithUndo } from "./BoardTopBar";
import "../../styles/board-home.css";

const SORTS = [
  ["updated", "Last edited"],
  ["created", "Newest"],
  ["title", "Name"],
  ["items", "Most items"],
] as const;
type Sort = (typeof SORTS)[number][0];

const ORDER: Record<Sort, (a: BoardMeta, b: BoardMeta) => number> = {
  updated: (a, b) => b.updated_at.localeCompare(a.updated_at),
  created: (a, b) => b.created_at.localeCompare(a.created_at),
  title: (a, b) => a.title.localeCompare(b.title, undefined, { numeric: true, sensitivity: "base" }),
  items: (a, b) => b.item_count - a.item_count,
};

/** How the home was last looked at, remembered on this computer. */
function useRemembered(key: string, initial: string): [string, (v: string) => void] {
  const [value, set] = useState(() => {
    try {
      return localStorage.getItem(key) ?? initial;
    } catch {
      return initial;
    }
  });
  return [
    value,
    (v: string) => {
      set(v);
      try {
        localStorage.setItem(key, v);
      } catch {
        /* only a convenience */
      }
    },
  ];
}

/** True once the element has come near the screen: with many boards only those looked at are drawn. */
function useSeen<T extends Element>(): [React.RefObject<T>, boolean] {
  const ref = useRef<T>(null);
  const [seen, setSeen] = useState(typeof IntersectionObserver === "undefined");
  useEffect(() => {
    if (seen || !ref.current) return;
    const watch = new IntersectionObserver((entries) => entries.some((e) => e.isIntersecting) && setSeen(true), { rootMargin: "300px" });
    watch.observe(ref.current);
    return () => watch.disconnect();
  }, [seen]);
  return [ref, seen];
}

/** The picture of one board. A locked board is never asked for: a lock stands in its place. */
function Thumb({ board }: { board: BoardMeta }) {
  const [ref, seen] = useSeen<HTMLSpanElement>();
  const { data } = useQuery({
    queryKey: ["board-sketch", board.id, board.version, board.updated_at], // again only when the board changed
    queryFn: () => api.boardSketch(board.id),
    enabled: seen && !board.locked,
    staleTime: Infinity,
    gcTime: 0, // nothing of it stays in memory once it is off this screen (a board locked meanwhile included)
  });
  return (
    <span className={cx("bs-frame", board.locked && "locked")} ref={ref}>
      {board.locked ? <Lock size={28} aria-hidden="true" /> : data ? <BoardSketch items={data.items} /> : null}
    </span>
  );
}

const Picture = ({ items }: { items: SketchItem[] | undefined }) => <span className="bs-frame">{items?.length ? <BoardSketch items={items} /> : <LayoutDashboard size={22} aria-hidden="true" />}</span>;

export function BoardList() {
  const ui = useUi();
  const qc = useQueryClient();
  // another window may have made, deleted or restored boards: look again now and then, and whenever this window gets focus
  const { data: boardsData } = useQuery({ queryKey: ["boards"], queryFn: api.boards, staleTime: 0, refetchOnMount: "always", refetchInterval: () => (document.visibilityState === "visible" ? 8000 : false) });
  const all = boardsData ?? [];
  const boards = all.filter((b) => !b.is_template);
  const own = all.filter((b) => b.is_template);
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
  const { data: pictures } = useQuery({ queryKey: ["board-template-sketches"], queryFn: api.boardTemplateSketches, staleTime: Infinity });
  const { data: homes } = useQuery({ queryKey: HOMES_KEY, queryFn: homesApi.homes, staleTime: 30_000 });
  const places = homes ? destinations(homes).filter((d) => d.group !== "home") : [];
  const placeOf = (b: BoardMeta) => places.find((d) => d.id === (b.project_id ? `project:${b.project_id}` : b.area_id ? `area:${b.area_id}` : ""));
  /** A folder shows what is in its sub-folders too. */
  const within = (b: BoardMeta, at: string) => {
    if (at === "all") return true;
    if (at === "starred") return !!b.starred;
    const mine = placeOf(b);
    if (at === "none") return !mine;
    const chosen = places.find((d) => d.id === at);
    if (!chosen) return true;
    return mine?.id === at || (chosen.group === "area" && !!mine?.path.startsWith(`${chosen.path} › `));
  };

  const [query, setQuery] = useState("");
  const q = query.trim();
  const { data: hits } = useQuery({ queryKey: ["board-search", q], queryFn: () => api.searchBoards(q), enabled: q.length > 0, gcTime: 0, placeholderData: (old) => old });
  const snippets = new Map(q ? hits?.map((h) => [h.id, h.snippet]) : []);
  const [sort, setSort] = useRemembered("ppos-boards-sort", "updated");
  const [at, setAt] = useRemembered("ppos-boards-place", "all");
  const where = at === "all" || at === "starred" || at === "none" || places.some((d) => d.id === at) ? at : "all";
  const shown = boards
    .filter((b) => within(b, where) && (!q || b.title.toLocaleLowerCase().includes(q.toLocaleLowerCase()) || (!b.locked && snippets.has(b.id))))
    .sort((a, b) => Number(!!b.starred) - Number(!!a.starred) || (ORDER[sort as Sort] ?? ORDER.updated)(a, b));

  const rows = useFirstThen(shown); // hundreds of boards must not hold the page back
  const refresh = () => void qc.invalidateQueries({ queryKey: ["boards"] });
  const attempt = (work: Promise<unknown>) => void work.then(refresh, (e) => toast.error(errorText(e)));
  const open = (b: BoardMeta, fresh = false) => {
    if (fresh) {
      try {
        sessionStorage.setItem("ppos-board-new", b.id); // its title is selected, so typing replaces it
      } catch {
        /* only used to select the title */
      }
    }
    refresh();
    ui.navigate("boards", b.id);
  };
  const create = async (template: string) => {
    // a blank board gets a name that looks like a name ("Untitled board 3"), and a board started inside a folder stays there
    let b = await api.createBoard(template === "blank" ? { template, title: `Untitled board ${boards.length + 1}` } : { template });
    if (where.startsWith("project:")) b = await api.fileBoard(b.id, { project_id: where.slice(8) });
    if (where.startsWith("area:")) b = await api.fileBoard(b.id, { area_id: where.slice(5) });
    open(b, true);
  };
  const importInput = useRef<HTMLInputElement>(null);
  const [importing, setImporting] = useState(false);
  const importFile = async (f: File) => {
    setImporting(true);
    try {
      const r = await api.importBoard(f);
      refresh();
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

  const [menu, setMenu] = useState<string | null>(null);
  const [moving, setMoving] = useState<BoardMeta | null>(null);
  const move = (to: { project_id: string | null; area_id: string | null }) => {
    if (moving) attempt(api.fileBoard(moving.id, to));
    setMoving(null);
  };
  const more = (b: BoardMeta, items: Parameters<typeof BarMenu>[0]["items"]) => (
    <BarMenu menu={`Actions for ${b.title}`} className="btn icon sm ghost" aria-label={`More for ${b.title}`} open={menu === b.id} setOpen={(o) => setMenu(o ? b.id : null)} items={items}>
      <MoreHorizontal size={16} />
    </BarMenu>
  );
  const remove = (b: BoardMeta) => ({ label: "Delete", danger: true, apart: true, run: () => void deleteBoardWithUndo(qc, b.id, b.title) });

  return (
    <div className="page boards-home">
      <header className="page-head">
        <div>
          <h1 className="page-title">Boards</h1>
          <div className="page-sub">Whiteboards for thinking visually.</div>
        </div>
        <button className="btn" disabled={importing} onClick={() => importInput.current?.click()} title="Miro: CSV export of stickies or cards, board JSON, or a .rtb backup (when readable)">
          {importing ? <Loader2 size={15} className="spin" /> : <Upload size={15} />} Import from Miro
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
      </header>

      <h2 className="section-label">Start a board</h2>
      <div className="board-templates">
        {Object.entries(templates).map(([id, name]) => (
          <button key={id} className="card board-template" onClick={() => void create(id).catch((e) => toast.error(errorText(e)))}>
            <Picture items={pictures?.templates[id]} />
            <span className="board-name">{name}</span>
          </button>
        ))}
        {own.map((t) => (
          <div key={t.id} className="board-card own">
            <button className="card board-template" onClick={() => (t.locked ? open(t) : attempt(api.copyBoard(t.id, false).then((b) => open(b, true))))}>
              <Thumb board={t} />
              <span className="board-name">{t.title.replace(/ \(template\)( \d+)?$/, "")}</span>
              <span className="faint">Your template</span>
            </button>
            <div className="board-card-actions">{more(t, [{ label: "Edit template", run: () => open(t) }, remove(t)])}</div>
          </div>
        ))}
      </div>

      <div className="boards-bar">
        <h2 className="section-label">Your boards</h2>
        <span className="boards-search">
          <Search size={14} aria-hidden="true" />
          <input className="input" type="search" value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Search titles and text" aria-label="Search boards" />
        </span>
        <select className="select" aria-label="Show" value={where} onChange={(e) => setAt(e.target.value)}>
          <option value="all">All boards</option>
          <option value="starred">Starred</option>
          <option value="none">Not in a folder</option>
          {(["project", "area"] as const).map((group) => (
            <optgroup key={group} label={group === "project" ? "Projects" : homeName(homes, "area")}>
              {places
                .filter((d) => d.group === group)
                .map((d) => (
                  <option key={d.id} value={d.id}>
                    {"  ".repeat(d.depth) + d.label}
                  </option>
                ))}
            </optgroup>
          ))}
        </select>
        <select className="select" aria-label="Sort by" value={sort} onChange={(e) => setSort(e.target.value)}>
          {SORTS.map(([id, name]) => (
            <option key={id} value={id}>
              {name}
            </option>
          ))}
        </select>
      </div>

      {shown.length === 0 ? (
        boardsData && (
          <EmptyState icon={LayoutDashboard} title={boards.length === 0 ? "No boards yet" : "No board here"}>
            {boards.length === 0 ? "Pick a template above. Everything stays on this machine." : "Change the search or the folder to see more."}
          </EmptyState>
        )
      ) : (
        <ul className="board-grid">
          {rows.map((b) => (
            <li key={b.id} className="board-card">
              <button className="card board-tile" onClick={() => ui.navigate("boards", b.id)}>
                <Thumb board={b} />
                <strong className="board-name">
                  {b.locked && <Lock size={13} aria-label="Locked" />} {b.emoji ? `${b.emoji} ` : ""}
                  {b.title}
                </strong>
                <span className="faint">
                  {b.item_count} item{b.item_count === 1 ? "" : "s"} · edited {relativeTime(b.updated_at)}
                  {placeOf(b) ? ` · ${placeOf(b)!.label}` : ""}
                </span>
                {!b.locked && snippets.has(b.id) && <span className="board-snippet">“{snippets.get(b.id)}”</span>}
              </button>
              <div className="board-card-actions">
                <button className={cx("btn icon sm ghost board-star", b.starred && "on")} aria-pressed={!!b.starred} aria-label={`Star ${b.title}`} title={b.starred ? "Remove the star" : "Star: shown first"} onClick={() => attempt(api.fileBoard(b.id, { starred: !b.starred }))}>
                  <Star size={16} />
                </button>
                {more(b, [
                  { label: "Open", run: () => ui.navigate("boards", b.id) },
                  { label: "Move to…", run: () => setMoving(b) },
                  ...(b.locked ? [] : [{ label: "Save as template", run: () => attempt(api.copyBoard(b.id, true).then((t) => toast.success("Saved as a template", { description: `“${t.title}” is under Start a board.` }))) }]),
                  remove(b),
                ])}
              </div>
            </li>
          ))}
        </ul>
      )}
      <DeletedBoards />
      <Dialog open={!!moving} onClose={() => setMoving(null)} label={`Move ${moving?.title ?? "board"}`} width={420}>
        <div className="board-move">
          <h3>Move “{moving?.title}” to</h3>
          <button className="btn ghost" onClick={() => move({ project_id: null, area_id: null })}>
            No folder
          </button>
          {places.map((d) => (
            <button key={d.id} className="btn ghost" style={{ paddingLeft: 12 + d.depth * 16 }} aria-current={moving && placeOf(moving)?.id === d.id ? "true" : undefined} onClick={() => move(d.id.startsWith("project:") ? { project_id: d.id.slice(8), area_id: null } : { project_id: null, area_id: d.id.slice(5) })}>
              {d.emoji ? `${d.emoji} ` : ""}
              {d.group === "project" ? d.path : d.label}
            </button>
          ))}
          {places.length === 0 && <p className="muted">Boards are filed under the projects and folders your notes use. Make one there first.</p>}
        </div>
      </Dialog>
    </div>
  );
}
