import { BlankForm, copyText } from "../components/blanks/BlankForm";
import { parseBlanks } from "../lib/blanks";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { AnimatePresence, motion } from "framer-motion";
import {
  BookOpen,
  BookOpenText,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  Clipboard,
  FilePlus2,
  FolderPlus,
  FolderX,
  GripVertical,
  History,
  Loader2,
  MessageSquareText,
  Plus,
  Sparkles,
  Trash2,
  Wand2,
  X,
} from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { toast } from "sonner";
import { ConfirmDialog } from "../components/ConfirmDialog";
import { Stars } from "../components/meetings";
import { BookTrashButton } from "../components/bookTrash";
import { Dialog, EmptyState, Sheet } from "../components/primitives";
import { api, ApiError } from "../lib/api";
import { askOlder } from "../lib/askOlder";
import { onItsWay, planRecovery } from "../lib/noteRecover";
import { copyKey, keepUntilStored, RECOVER_EVENT, retryKeeping, useKeepFailing } from "../lib/recoveryCopy";
import { adopt, allSavers, type Changes, claimOutboxes, clearOutbox, describeSaveError, followServer, hookUnload, NoteSaver, type OutboxEntry, peekOutboxes, saverFor, type SaveState, writeOutbox } from "../lib/noteSaver";
import { afterComposition, replaceFocusedText } from "../lib/takeover";
import { discardWaiting } from "../lib/outboxScan";
import { cutTitle, TITLE_LIMIT, titleLength } from "../lib/titleFit";
import type { BookNode, Improvement, NodeKind, Page } from "../lib/types";
import { useUi } from "../lib/ui-store";
import { cx, isTypingTarget, relativeTime, wordDiff } from "../lib/util";
import { tryUndo } from "../lib/tryUndo";
import { Waited } from "../components/Waited";

const STYLES: { id: string; label: string; hint: string }[] = [
  { id: "clearer", label: "Clearer", hint: "Goal first, then context, then the ask" },
  { id: "specific", label: "More specific", hint: "Inputs, outputs, edge cases, acceptance" },
  { id: "context", label: "Add context", hint: "Language, files, constraints — placeholders for unknowns" },
  { id: "format", label: "Output format", hint: "Say exactly what to return" },
  { id: "concise", label: "Concise", hint: "Shorter, nothing lost" },
];
/** The longest title a page may have (the server refuses more): the field stops there, and a longer one from an old draft is cut when sent. */
const MAX_TITLE = TITLE_LIMIT;
const LAST_BOOK = "ppos.lastBook";
const SPREAD_KEY = "ppos.bookSpread";

/** A deleted page answers 404 every time: asking again three times only fills the console. */
const retryUnlessGone = (n: number, e: unknown) => !(e instanceof ApiError && e.status === 404) && n < 3;

function useMediaQuery(q: string): boolean {
  const [m, setM] = useState(() => window.matchMedia(q).matches);
  useEffect(() => {
    const mq = window.matchMedia(q);
    const on = () => setM(mq.matches);
    mq.addEventListener("change", on);
    return () => mq.removeEventListener("change", on);
  }, [q]);
  return m;
}

/** Depth-first reading order of pages = the book's page numbering. */
function readingOrder(nodes: BookNode[]): BookNode[] {
  const kids = new Map<string | null, BookNode[]>();
  for (const n of nodes) kids.set(n.parent_id, [...(kids.get(n.parent_id) ?? []), n]);
  for (const list of kids.values()) list.sort((a, b) => a.position - b.position);
  const out: BookNode[] = [];
  const walk = (pid: string | null) => {
    for (const n of kids.get(pid) ?? []) {
      if (n.kind === "page") out.push(n);
      else walk(n.id);
    }
  };
  walk(null);
  return out;
}

function breadcrumb(nodes: BookNode[], id: string): BookNode[] {
  const byId = new Map(nodes.map((n) => [n.id, n]));
  const out: BookNode[] = [];
  let cur = byId.get(id)?.parent_id ?? null;
  while (cur) {
    const n = byId.get(cur);
    if (!n) break;
    out.unshift(n);
    cur = n.parent_id;
  }
  return out;
}

export function PromptBookView({ pageId }: { pageId?: string }) {
  const ui = useUi();
  const qc = useQueryClient();
  const { data: books = [], isLoading } = useQuery({ queryKey: ["books"], queryFn: api.books });
  const { data: pageForRoute, error: routeError } = useQuery({ queryKey: ["page", pageId], queryFn: () => api.node(pageId!), enabled: !!pageId, retry: retryUnlessGone });
  const routeGone = !!pageId && !pageForRoute && routeError instanceof ApiError && routeError.status === 404; // opened (or reloaded onto) a page that is deleted
  const [bookId, setBookId] = useState<string | null>(() => {
    try {
      return localStorage.getItem(LAST_BOOK);
    } catch {
      return null;
    }
  });
  const activeBookId = pageForRoute?.book_id ?? (books.some((b) => b.id === bookId) ? bookId : books[0]?.id) ?? null;
  useEffect(() => {
    if (!activeBookId) return;
    try {
      localStorage.setItem(LAST_BOOK, activeBookId);
    } catch {
      /* per-browser convenience only */
    }
  }, [activeBookId]);
  const { data: tree } = useQuery({ queryKey: ["book-tree", activeBookId], queryFn: () => api.bookTree(activeBookId!), enabled: !!activeBookId });
  const nodes = useMemo(() => tree?.nodes ?? [], [tree]);
  const pages = useMemo(() => readingOrder(nodes), [nodes]);
  // Never fall back to another page while the requested one is still loading
  // (otherwise typing could land in the wrong page).
  const currentId = pageId && (nodes.some((n) => n.id === pageId) || pageForRoute?.id === pageId) ? pageId : pages[0]?.id;
  const index = pages.findIndex((p) => p.id === currentId);
  const [direction, setDirection] = useState(1);
  const wide = useMediaQuery("(min-width: 1900px)");
  const [spreadPref, setSpreadPref] = useState(() => {
    try {
      return localStorage.getItem(SPREAD_KEY) !== "off";
    } catch {
      return true;
    }
  });
  const spread = wide && spreadPref && index >= 0 && index < pages.length - 1;
  const nextPage = spread ? pages[index + 1] : undefined;
  const refreshTree = useCallback(() => qc.invalidateQueries({ queryKey: ["book-tree"] }), [qc]);

  const go = useCallback(
    (delta: number) => {
      const next = pages[index + delta];
      if (!next) return;
      setDirection(delta);
      ui.navigate("book", next.id);
    },
    [pages, index, ui],
  );

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (isTypingTarget(e.target) || e.metaKey || e.ctrlKey) return;
      if (e.key === "ArrowRight") go(1);
      if (e.key === "ArrowLeft") go(-1);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [go]);

  const create = async (kind: NodeKind, parentId: string | null) => {
    if (!activeBookId) return;
    const title = kind === "page" ? "" : kind === "chapter" ? "New chapter" : "New section";
    try {
      const n = await api.createNode({ book_id: activeBookId, kind, title, parent_id: parentId });
      qc.setQueryData(["page", n.id], n);
      await refreshTree(); // tree contains the new page before we open it
      if (kind === "page") {
        setDirection(1);
        ui.navigate("book", n.id);
      }
    } catch (e) {
      toast.error(`Couldn’t add the ${kind}`, { description: e instanceof Error ? e.message : undefined });
    }
  };

  if (isLoading) return <div className="page faint">Loading…</div>;
  if (books.length === 0) return <FirstBook onCreated={(id) => { setBookId(id); void qc.invalidateQueries({ queryKey: ["books"] }); }} />;

  return (
    <div className="book-layout" data-pane={pageId ? "detail" : "list"}>
      <h1 className="sr-only">Prompt Book</h1>
      <button className="notes-back btn sm ghost" aria-label="Back to the contents" onClick={() => ui.navigate("book")}>
        <ChevronLeft /> Contents
      </button>
      <aside className="book-toc">
        <div className="toc-head">
          <select
            className="select"
            value={activeBookId ?? ""}
            aria-label="Book"
            onChange={(e) => {
              setBookId(e.target.value);
              ui.navigate("book");
            }}
          >
            {books.map((b) => (
              <option key={b.id} value={b.id}>
                {b.emoji ? `${b.emoji} ` : ""}
                {b.title}
              </option>
            ))}
          </select>
          <button
            className="btn icon"
            aria-label="New book"
            title="New book"
            onClick={async () => {
              const t = prompt("Name of the new book", "Prompts");
              if (!t) return;
              const b = await api.createBook({ title: t, emoji: "📘" });
              setBookId(b.id);
              void qc.invalidateQueries({ queryKey: ["books"] });
              ui.navigate("book");
            }}
          >
            <Plus />
          </button>
        </div>
        <div className="toc-actions">
          <button className="btn sm" onClick={() => void create("page", null)}>
            <FilePlus2 /> Page
          </button>
          <button className="btn sm ghost" onClick={() => void create("chapter", null)}>
            <FolderPlus /> Chapter
          </button>
          <BookTrashButton bookId={activeBookId} />
          {wide && (
            <button
              className="btn sm ghost"
              aria-pressed={spreadPref}
              title="Show two pages side by side"
              style={{ marginLeft: "auto" }}
              onClick={() => {
                setSpreadPref((v) => {
                  try {
                    localStorage.setItem(SPREAD_KEY, v ? "off" : "on");
                  } catch {
                    /* per-browser preference only */
                  }
                  return !v;
                });
              }}
            >
              <BookOpen /> {spreadPref ? "Spread" : "Single"}
            </button>
          )}
        </div>
        <Toc nodes={nodes} currentId={currentId} onOpen={(id) => ui.navigate("book", id)} onCreate={create} onChanged={() => void refreshTree()} pageNumbers={pages} />
      </aside>

      <main className="book-desk">
        {routeGone ? (
          <GonePage key={pageId} pageId={pageId!} bookId={activeBookId} onChanged={() => void refreshTree()} />
        ) : currentId ? (
          <div className={cx("book-stage", spread && "spread")}>
            <button className="page-turn left" aria-label="Previous page" disabled={index <= 0} onClick={() => go(-1)}>
              <ChevronLeft />
            </button>
            <AnimatePresence mode="wait" custom={direction} initial={false}>
              <motion.div
                key={currentId}
                custom={direction}
                className="page-sheet-wrap"
                initial={{ opacity: 0, rotateY: direction > 0 ? -14 : 14, x: direction > 0 ? 40 : -40 }}
                animate={{ opacity: 1, rotateY: 0, x: 0 }}
                exit={{ opacity: 0, rotateY: direction > 0 ? 10 : -10, x: direction > 0 ? -30 : 30 }}
                transition={{ duration: 0.28, ease: [0.2, 0.8, 0.2, 1] }}
                style={{ transformOrigin: direction > 0 ? "left center" : "right center" }}
              >
                <PageEditor
                  key={currentId}
                  pageId={currentId}
                  nodes={nodes}
                  number={index + 1}
                  total={pages.length}
                  onChanged={() => void refreshTree()}
                  onDeleted={() => {
                    void refreshTree();
                    const fallback = pages[index - 1] ?? pages[index + 1];
                    ui.navigate("book", fallback?.id);
                  }}
                />
              </motion.div>
            </AnimatePresence>
            {nextPage && (
              <AnimatePresence mode="wait" initial={false}>
                <motion.div key={nextPage.id} initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} transition={{ duration: 0.2 }}>
                  <FacingPage id={nextPage.id} number={index + 2} total={pages.length} onOpen={() => go(1)} />
                </motion.div>
              </AnimatePresence>
            )}
            <button className="page-turn right" aria-label="Next page" disabled={index >= pages.length - 1} onClick={() => go(1)}>
              <ChevronRight />
            </button>
          </div>
        ) : (
          <div style={{ height: "100%", display: "grid", placeItems: "center" }}>
            <EmptyState icon={BookOpenText} title="An empty book">
              Add a page for your first prompt, or a chapter to organise them.
            </EmptyState>
          </div>
        )}
      </main>
    </div>
  );
}

function FirstBook({ onCreated }: { onCreated: (id: string) => void }) {
  const [title, setTitle] = useState("My prompts");
  return (
    <div className="page" style={{ maxWidth: 52 + "rem", margin: "6vh auto" }}>
      <div className="soon-hero">
        <div className="project-icon" style={{ background: "var(--accent)", width: "2.6rem", height: "2.6rem", borderRadius: 10 }}>
          <BookOpenText size={20} />
        </div>
        <h1>Your Prompt Book</h1>
        <p>
          A book for everything you ask AI assistants: write prompts page by page, organise them in chapters and sections, reuse them with
          <code> {"{{variables}}"}</code>, keep every version, and polish them with your local AI before copying to Copilot.
        </p>
        <form
          style={{ display: "flex", gap: 8, marginTop: 18 }}
          onSubmit={async (e) => {
            e.preventDefault();
            const b = await api.createBook({ title, emoji: "📘" });
            onCreated(b.id);
          }}
        >
          <input className="input" value={title} onChange={(e) => setTitle(e.target.value)} aria-label="Book title" autoFocus />
          <button className="btn primary" type="submit">
            <Plus /> Create book
          </button>
        </form>
      </div>
    </div>
  );
}

/**
 * A page that was opened (or reloaded onto) after it was deleted, here or elsewhere: say so, show the text this browser still
 * holds for it, and offer to bring the page back (with its chapter or section when that was deleted too) or keep the text as a new page.
 */
function GonePage({ pageId, bookId, onChanged }: { pageId: string; bookId: string | null; onChanged: () => void }) {
  const qc = useQueryClient();
  const ui = useUi();
  const key = `book:${pageId}`;
  const { data: where } = useQuery({ queryKey: ["page-state", pageId], queryFn: () => api.nodeState(pageId), refetchInterval: 5000, retry: false });
  const [busy, setBusy] = useState(false);
  const [waiting, setWaiting] = useState(() => peekOutboxes(key));
  const bodies = useMemo(() => [...new Set(waiting.map((w) => w.entry.pending.body).filter((b): b is string => b !== undefined))], [waiting]);
  const title = waiting.map((w) => w.entry.pending.title ?? w.entry.label).find((t) => !!t) ?? where?.title ?? "Untitled page";
  useEffect(() => {
    if (where?.state === "live") void qc.invalidateQueries({ queryKey: ["page", pageId] }); // restored elsewhere: the page opens, and puts the text back
  }, [where?.state, pageId, qc]);
  const refresh = () => {
    for (const k of ["book-trash", "book-tree", "books"]) void qc.invalidateQueries({ queryKey: [k] });
    onChanged();
  };
  const restore = async () => {
    setBusy(true);
    try {
      await api.restoreDeletedNode(pageId); // brings its chapter or section back with it
      await qc.invalidateQueries({ queryKey: ["page", pageId] });
      refresh();
      toast.success("The page is back");
    } catch (e) {
      toast.error("Couldn’t restore the page", { description: e instanceof Error ? e.message : undefined });
    } finally {
      setBusy(false);
    }
  };
  const saveAsNew = async () => {
    setBusy(true);
    try {
      const book = where?.book_id ?? bookId ?? (await api.books())[0]?.id;
      if (!book) throw new Error("There is no Prompt Book to put it in.");
      let made: Page | undefined;
      for (const body of bodies.length ? bodies : [""]) {
        made = await api.createNode({ book_id: book, kind: "page", title, copy_label: "recovered", body, client_key: copyKey(`gone:${key}`, title, body) });
        discardWaiting({ keys: waiting.filter((w) => (w.entry.pending.body ?? "") === body).map((w) => w.key) }); // only once this text is stored
      }
      discardWaiting({ keys: waiting.map((w) => w.key) });
      setWaiting([]);
      refresh();
      toast.success("Your text is kept as a new page", { description: made?.title });
      if (made) ui.navigate("book", made.id);
    } catch (e) {
      toast.error("Couldn’t save the text as a new page", { description: e instanceof Error ? e.message : "It is still kept here." });
    } finally {
      setBusy(false);
    }
  };
  const trashed = where?.state === "trashed";
  const inside = trashed && where?.root_id && where.root_id !== pageId;
  return (
    <article className="page-sheet" aria-label="Deleted page">
      <div className="note-banner error" role="alert">
        <span className="grow">
          <strong>{trashed ? "This page was deleted" : where ? "This page no longer exists" : "Looking for this page…"}</strong>
          {trashed ? (inside ? ` — it is in the trash with its ${where?.root_kind ?? "chapter"} “${where?.root_title ?? ""}”.` : " — it is in the trash.") : where ? " — it was removed for good." : ""}
          {bodies.length > 0 ? " The text you typed is shown below and is not lost." : ""}
        </span>
        {trashed && (
          <button className="btn sm primary" disabled={busy} onClick={() => void restore()}>
            Restore page
          </button>
        )}
        {(bodies.length > 0 || trashed) && where && (
          <button className="btn sm" disabled={busy} onClick={() => void saveAsNew()}>
            Save as new page
          </button>
        )}
        <button className="btn sm ghost" onClick={() => ui.navigate("book")}>
          Back to the contents
        </button>
      </div>
      <h2 className="page-title" style={{ fontSize: "1.3rem" }}>{title}</h2>
      {bodies.map((b, i) => (
        <textarea key={i} className="page-body" readOnly aria-label={bodies.length > 1 ? `Unsaved text ${i + 1}` : "Unsaved text"} value={b} />
      ))}
    </article>
  );
}

function Toc({
  nodes,
  currentId,
  onOpen,
  onCreate,
  onChanged,
  pageNumbers,
}: {
  nodes: BookNode[];
  currentId?: string;
  onOpen: (id: string) => void;
  onCreate: (kind: NodeKind, parent: string | null) => Promise<void>;
  onChanged: () => void;
  pageNumbers: BookNode[];
}) {
  const qc = useQueryClient();
  const ui = useUi();
  const [collapsed, setCollapsed] = useState<Set<string>>(new Set());
  const [dragId, setDragId] = useState<string | null>(null);
  const [overId, setOverId] = useState<string | null>(null);
  const byParent = useMemo(() => {
    const m = new Map<string | null, BookNode[]>();
    for (const n of nodes) m.set(n.parent_id, [...(m.get(n.parent_id) ?? []), n]);
    for (const l of m.values()) l.sort((a, b) => a.position - b.position);
    return m;
  }, [nodes]);
  const numberOf = useMemo(() => new Map(pageNumbers.map((p, i) => [p.id, i + 1])), [pageNumbers]);

  const drop = async (target: BookNode | null) => {
    setOverId(null);
    const id = dragId;
    setDragId(null);
    if (!id || id === target?.id) return;
    // Onto a chapter/section: move inside. Onto a page: place right after it.
    const parent = target ? (target.kind === "page" ? target.parent_id : target.id) : null;
    const position = target && target.kind === "page" ? target.position + 0.5 : undefined;
    try {
      await api.moveNode(id, parent, position);
      onChanged();
    } catch (e) {
      toast.error((e as Error).message);
    }
  };

  const branchIds = (n: BookNode) => {
    const ids = new Set<string>([n.id]);
    for (let grew = true; grew; ) {
      grew = false;
      for (const x of nodes) if (x.parent_id && ids.has(x.parent_id) && !ids.has(x.id)) (ids.add(x.id), (grew = true));
    }
    return ids;
  };
  const [ask, setAsk] = useState<BookNode | null>(null);

  /** Delete a chapter or section with everything in it: it goes to the trash (kept until you empty it) and Undo brings the whole branch back. */
  const removeBranch = async (n: BookNode) => {
    const ids = branchIds(n);
    const label = n.title.trim() || (n.kind === "chapter" ? "Untitled chapter" : "Untitled section");
    const openAt = currentId !== undefined && ids.has(currentId) ? currentId : undefined; // the page that was open: Undo goes back to it
    // what is typed in a page of the branch is stored first, so the trashed page (and Undo) holds it
    const open = allSavers().filter((s) => s.noteId.startsWith("book:") && ids.has(s.noteId.slice(5)));
    for (const s of open) {
      if (!(await s.flush())) return void toast.error(`Couldn’t delete “${label}”`, { description: "Text in one of its pages could not be saved first, so nothing was deleted." });
    }
    try {
      await api.deleteNode(n.id);
    } catch (e) {
      return void toast.error(deleteFailure(label, e));
    }
    // typed while the delete was running (the stored pages are in the trash now): kept for Undo, and in this browser until then
    const late: { id: string; key: string; entry: OutboxEntry }[] = [];
    for (const s of open) {
      const entry = s.outboxEntry();
      if (hasText(entry.pending)) late.push({ id: s.noteId.slice(5), key: s.noteId, entry });
      s.discard();
      if (hasText(entry.pending)) writeOutbox(s.noteId, entry);
    }
    for (const k of ["book-trash", "book-tree"]) void qc.invalidateQueries({ queryKey: [k] });
    if (openAt) ui.navigate("book");
    const pagesIn = nodes.filter((x) => ids.has(x.id) && x.kind === "page").length;
    toast(`Deleted “${label}”`, {
      description: pagesIn ? `${pagesIn} ${pagesIn === 1 ? "page" : "pages"} went with it.${late.length ? " Text typed meanwhile comes back with Undo." : ""}` : undefined,
      duration: 12_000,
      action: {
        label: "Undo",
        onClick: () => tryUndo(() => api
            .restoreDeletedNode(n.id)
            .then(async () => {
              for (const l of late) {
                await putBackLate(l.id, l.entry.pending);
                clearOutbox(l.key);
              }
              for (const k of ["book-trash", "book-tree"]) void qc.invalidateQueries({ queryKey: [k] });
              toast.success(`Restored “${label}”`);
              if (openAt) ui.navigate("book", openAt); // back to the page that was open
            })),
      },
    });
  };

  const render = (parent: string | null, depth: number): JSX.Element[] =>
    (byParent.get(parent) ?? []).map((n) => {
      const isOpen = !collapsed.has(n.id);
      return (
        <div key={n.id}>
          <div
            className={cx("toc-row", `kind-${n.kind}`, n.id === currentId && "active", overId === n.id && "drop")}
            style={{ paddingLeft: `${0.5 + depth * 0.9}rem` }}
            draggable
            onDragStart={(e) => {
              setDragId(n.id);
              e.dataTransfer.effectAllowed = "move";
            }}
            onDragOver={(e) => {
              e.preventDefault();
              setOverId(n.id);
            }}
            onDragLeave={() => setOverId((o) => (o === n.id ? null : o))}
            onDrop={(e) => {
              e.preventDefault();
              void drop(n);
            }}
            onClick={() => (n.kind === "page" ? onOpen(n.id) : setCollapsed((c) => { const s = new Set(c); if (s.has(n.id)) s.delete(n.id); else s.add(n.id); return s; }))}
            role="treeitem"
            aria-expanded={n.kind === "page" ? undefined : isOpen}
            aria-selected={n.id === currentId}
            tabIndex={0}
            onKeyDown={(e) => e.key === "Enter" && n.kind === "page" && onOpen(n.id)}
          >
            <GripVertical className="grip" />
            {n.kind !== "page" && <ChevronDown className={cx("caret", !isOpen && "closed")} />}
            <span className="toc-emoji">{n.emoji ?? (n.kind === "page" ? "📄" : n.kind === "chapter" ? "📚" : "🗂️")}</span>
            <span className="toc-title">{n.title}</span>
            {n.kind === "page" ? (
              <span className="toc-num">{numberOf.get(n.id)}</span>
            ) : (
              <span className="toc-add">
                <button className="btn icon sm ghost" title="Add page here" aria-label={`Add page to ${n.title}`} onClick={(e) => { e.stopPropagation(); void onCreate("page", n.id); }}>
                  <FilePlus2 />
                </button>
                <button className="btn icon sm ghost" title="Add section here" aria-label={`Add section to ${n.title}`} onClick={(e) => { e.stopPropagation(); void onCreate("section", n.id); }}>
                  <FolderPlus />
                </button>
                <button className="btn icon sm ghost danger" title={`Delete this ${n.kind} and its pages (kept until you empty the trash)`} aria-label={`Delete ${n.kind} ${n.title}`} onClick={(e) => { e.stopPropagation(); setAsk(n); }}>
                  <FolderX />
                </button>
              </span>
            )}
          </div>
          {n.kind !== "page" && isOpen && render(n.id, depth + 1)}
        </div>
      );
    });

  return (
    <div className="toc" role="tree" aria-label="Table of contents">
      {render(null, 0)}
      <ConfirmDialog
        open={ask !== null}
        title={ask ? `Delete ${ask.kind} “${ask.title.trim() || "Untitled"}”?` : "Delete?"}
        confirmLabel={ask ? `Delete ${ask.kind}` : "Delete"}
        danger
        onClose={() => setAsk(null)}
        onConfirm={() => {
          const n = ask;
          setAsk(null);
          if (n) void removeBranch(n);
        }}
      >
        {ask && (() => {
          const ids = branchIds(ask);
          const count = nodes.filter((x) => ids.has(x.id) && x.kind === "page").length;
          return <p>{count === 0 ? "It has no pages." : `${count} ${count === 1 ? "page goes" : "pages go"} with it.`} Everything is kept in the trash until you empty it, and Undo brings it back right away.</p>;
        })()}
      </ConfirmDialog>
      <div
        className={cx("toc-root-drop", dragId && "visible", overId === "__root" && "drop")}
        onDragOver={(e) => {
          e.preventDefault();
          setOverId("__root");
        }}
        onDrop={(e) => {
          e.preventDefault();
          void drop(null);
        }}
      >
        Drop here to move to the top level
      </div>
    </div>
  );
}

/** Where a page was, for a copy of its text: the server, or (deleted elsewhere, with its chapter, or purged) the book it was in. A copy never needs the chapter: it goes to the book root. */
async function whereWas(pageId: string, label?: string): Promise<{ book_id: string; parent_id: string | null; title: string; body?: string }> {
  const found = await api.nodeState(pageId); // always answers: no 404 to retry on
  if (found.state === "live") return api.node(pageId);
  if (found.book_id) return { book_id: found.book_id, parent_id: null, title: found.title || label || "Untitled page" };
  const book = (await api.books())[0]; // purged: its book is not known any more; the text goes to the first book
  if (!book) throw new ApiError(404, "there is no Prompt Book to keep the text in");
  return { book_id: book.id, parent_id: null, title: label || "Untitled page" };
}

/** Does this hold anything typed? */
const hasText = (c: Changes) => c.body !== undefined || c.title !== undefined || c.rating !== undefined;

/** Text typed while a delete was in flight, written back into the page that Undo brought back (never over newer text: a refused save keeps it as a copy). */
async function putBackLate(id: string, late: Changes): Promise<void> {
  if (!hasText(late)) return;
  const back = await api.node(id);
  const c: Changes = { ...late };
  if (c.body !== undefined && c.body.trimEnd() === back.body.trimEnd()) delete c.body;
  if (c.title !== undefined) c.title = cutTitle(c.title);
  if (c.title !== undefined && c.title === back.title) delete c.title;
  if (!hasText(c)) return;
  try {
    await api.updateNode(id, { ...(c as Partial<Page>), base_rev: back.rev });
  } catch (e) {
    if (c.body === undefined) throw e;
    await api.createNode({ book_id: back.book_id, kind: "page", title: c.title ?? back.title, copy_label: "unsaved copy", body: c.body, client_key: copyKey(`late:${id}`, c.body) });
    toast.warning(`“${back.title}” changed meanwhile; the text you typed while it was deleted was kept as a new page`);
  }
}

/** What to say when a delete did not happen (the page is still there). */
function deleteFailure(title: string, e: unknown): string {
  const status = (e as { status?: number } | null)?.status;
  const what = title.trim() ? `“${title.trim()}”` : "the page";
  if (status === undefined) return `Couldn’t delete ${what} — Personal OS can’t be reached. Nothing was deleted.`;
  const why = e instanceof Error && e.message ? `: ${e.message}` : "";
  return `Couldn’t delete ${what}${why}. Nothing was deleted.`;
}

const SAVE_LABEL: Record<SaveState, string> = { saved: "Saved", saving: "Saving…", dirty: "Editing", error: "Not saved — retrying", conflict: "Not saved — changed elsewhere", deleted: "Not saved — deleted elsewhere" };

function PageEditor({ pageId, nodes, number, total, onChanged, onDeleted }: { pageId: string; nodes: BookNode[]; number: number; total: number; onChanged: () => void; onDeleted: () => void }) {
  const qc = useQueryClient();
  const ui = useUi();
  const { data: page } = useQuery({ queryKey: ["page", pageId], queryFn: () => api.node(pageId), retry: retryUnlessGone, refetchInterval: (q) => (q.state.error instanceof ApiError && q.state.error.status === 404) || allSavers().some((s) => s.noteId === `book:${pageId}` && s.state === "deleted") ? false : 8000 }); // another tab may change it (a deleted page is not asked for again: the quiet check below watches it)
  const [title, setTitle] = useState<string | null>(null);
  const [body, setBody] = useState<string | null>(null);
  const [improveOpen, setImproveOpen] = useState(false);
  const [historyOpen, setHistoryOpen] = useState(false);
  const [filling, setFilling] = useState(false);
  const [resolving, setResolving] = useState(false);
  const [titleCut, setTitleCut] = useState(false);
  const [composed, setComposed] = useState(0); // a composition that held back a newer text is over
  const titleRef = useRef<HTMLInputElement>(null);
  const bodyRef = useRef<HTMLTextAreaElement>(null);
  const working = useRef(false);
  const changedRef = useRef(onChanged);
  changedRef.current = onChanged;
  const latest = useRef({ body: "", title: "" }); // what the fields hold now (a closure of an earlier render holds older text)

  // The same safe-saving rules as notes: one save at a time, each based on the revision the last one returned, a
  // refused save (the page changed in another tab) is a conflict and never an overwrite, text kept until stored.
  const saverKey = `book:${pageId}`;
  const saver = useMemo(
    () =>
      saverFor<Page>(
        saverKey,
        () =>
          new NoteSaver<Page>(saverKey, {
            send: (changes, o) => {
              // a title over the limit is cut, never the reason the text of the page cannot be saved
              const c = typeof changes.title === "string" && titleLength(changes.title) > MAX_TITLE ? { ...changes, title: cutTitle(changes.title, MAX_TITLE) } : changes;
              return api.updateNode(pageId, { ...(c as Partial<Page>), base_rev: o.baseRev, keep_stored: o.overwrite }, o.unloading);
            },
            onSaved: (p) => {
              qc.cancelQueries({ queryKey: ["page", pageId] }).catch(() => undefined); // an older refetch would bring older text back
              qc.setQueryData(["page", pageId], p);
              changedRef.current();
            },
          }),
      ),
    [saverKey, pageId, qc],
  );
  const state: SaveState = useSyncExternalStore(saver.subscribe, () => saver.state);
  const stateMessage = useSyncExternalStore(saver.subscribe, () => saver.message);
  const retrying = useSyncExternalStore(saver.subscribe, () => saver.retrying);
  useEffect(() => hookUnload(), []);
  if (page) saver.hold(page); // the outbox entry remembers it, to name this page's waiting text after it is purged

  // Text another tab (closed or crashed) or an earlier load left in the outbox: back in when the page is still as it was
  // typed on top of, otherwise kept as a page of its own.
  const recover = () => {
    if (!page) return;
    const idle = !saver.hasPending && !saver.saving && saver.state === "saved";
    for (const r of claimOutboxes(saverKey, { ownIsLeftover: idle })) {
      const plan = planRecovery(r.entry, page, saver.hasPending || saver.saving);
      const settled = () => {
        if (!plan.ask) return r.done();
        const save = (c: Changes, rev: number) => api.updateNode(pageId, { ...(c as Partial<Page>), base_rev: rev }).then(() => void qc.invalidateQueries({ queryKey: ["page", pageId] }));
        askOlder(r, saverKey, page, plan.ask, { read: () => api.node(pageId), save }, (c) => c.title !== undefined && setTitle(c.title));
      };
      if (plan.kind === "copy" && onItsWay(r.entry.pending, saver.unsaved)) saver.whenSaved(r.done);
      else if (plan.kind === "drop") settled();
      else if (plan.kind === "queue") {
        settled();
        saver.setRev(page.rev, page.body);
        saver.queue(plan.changes);
        writeOutbox(saverKey, saver.outboxEntry());
        // (the field is filled from the saver's own text below, so the next keystroke builds on the recovered text, not the old one)
        // once it is stored it is also kept as a version, so History holds the recovered text
        void saver.flush().then((ok) => (ok ? api.snapshotPage(pageId, "restored after the page closed").catch(() => undefined) : undefined));
        toast.success("Text you typed before the page closed was restored", { description: "It is being saved now." });
      } else {
        // the entry is only removed once the copy is stored; until then it is retried (and the page says so instead of "Saved")
        void keepUntilStored({
          id: `recover:${copyKey(saverKey, plan.body)}`, // two pages that left the same text make one copy
          scope: saverKey,
          what: "a new page",
          create: () => api.createNode({ book_id: page.book_id, kind: "page", title: page.title, copy_label: "unsaved copy", parent_id: page.parent_id, body: plan.body, client_key: copyKey(`recover:${r.key}`, plan.body) }),
        }).then((stored) => {
          if (!stored) return r.release();
          settled();
          changedRef.current();
          toast.warning(`“${page.title}” changed after you left; the text you typed was kept as a new page`, { id: `recovered:${copyKey(saverKey, plan.body)}`, duration: 10_000 });
        });
      }
    }
  };
  useMemo(recover, [page?.id, saver]); // eslint-disable-line react-hooks/exhaustive-deps
  const recoverRef = useRef(recover);
  recoverRef.current = recover;
  useEffect(() => {
    // the recovery panel's "Open" on a page that is already open: look for text left for it again
    const on = (e: Event) => {
      if ((e as CustomEvent<{ scope: string }>).detail?.scope === saverKey) recoverRef.current();
    };
    window.addEventListener(RECOVER_EVENT, on);
    return () => window.removeEventListener(RECOVER_EVENT, on);
  }, [saverKey]);
  const keepFailing = useKeepFailing(saverKey);

  useEffect(() => {
    if (!page) return;
    if (body === null) {
      if (saver.revision === null || saver.idle) saver.setRev(page.rev, page.body);
      setBody(saver.unconfirmedBody ?? page.body); // typed or being sent: never an older text than the saver holds
      const t = saver.unsaved.title ?? page.title;
      setTitle(t === "Untitled page" ? "" : t);
      return;
    }
    // a letter is being composed: look again once it is in
    if (afterComposition(() => setComposed((n) => n + 1))) return;
    const put = (next: string) => {
      replaceFocusedText(bodyRef.current, body, next); // the caret stays beside its words
      setBody(next);
    };
    // only a NEWER revision is news (a slow refetch answering after our own save carries older text), and only when nothing typed here is unsaved
    if (followServer(page.rev, saver, false)) {
      saver.setRev(page.rev, page.body);
      put(page.body);
      const name = page.title === "Untitled page" ? "" : page.title;
      replaceFocusedText(titleRef.current, title ?? "", name);
      setTitle(name);
    } else if (saver.idle && saver.knownBody !== undefined && saver.knownBody !== body) {
      put(saver.knownBody); // the saver stored text the field does not show (a recovered edit): show what is stored
    }
  }, [page, body, saver, state, composed]);

  useEffect(() => {
    if (saver.state === "error" || saver.hasPending) void saver.retryNow(); // text kept from an earlier visit
    return () => {
      void saver.flush();
      adopt(saver, async (unsaved) => {
        // where the page was: the cache, else the server, else (deleted elsewhere) the trash entry that remembers its book
        const was = qc.getQueryData<Page>(["page", pageId]) ?? (await whereWas(pageId, saver.label));
        const copyBody = unsaved.body ?? was.body ?? "";
        const copyTitle = unsaved.title ?? was.title;
        await api.createNode({ book_id: was.book_id, kind: "page", title: copyTitle, copy_label: "unsaved copy", parent_id: was.parent_id, body: copyBody, client_key: copyKey(`rescue:${saverKey}`, copyTitle, copyBody) });
        changedRef.current();
        toast.warning(`“${was.title}” was changed elsewhere; your latest text was kept as a new page`, { duration: 10_000 });
      });
    };
  }, [saver, qc, pageId]);

  // "deleted elsewhere" ends when the page is back (restored in another tab): the banner goes and the text is saved on top of it.
  // Saved on the revision the editor knew, so a page that changed meanwhile is a conflict to choose from, never an overwrite or a second copy.
  useEffect(() => {
    if (state !== "deleted") return;
    let live = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    // a quiet check (it always answers 200, so no 404 fills the console); a page that is gone for good is asked less and less often
    let wait = 4000;
    const look = async () => {
      try {
        const where = await api.nodeState(pageId);
        if (!live || saver.state !== "deleted") return;
        if (where.state === "live") {
          const back = await api.node(pageId);
          if (!live || saver.state !== "deleted") return;
          qc.setQueryData(["page", pageId], back);
          void qc.invalidateQueries({ queryKey: ["book-trash"] });
          void saver.resume();
          return;
        }
        wait = where.state === "gone" ? Math.min(wait * 2, 60_000) : 4000;
      } catch {
        /* offline or busy: look again */
      }
      if (live) timer = setTimeout(() => void look(), wait);
    };
    timer = setTimeout(() => void look(), wait);
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [state, pageId, saver, qc]);

  if (!page || body === null || title === null) return <div className="page-sheet faint">Loading…</div>;

  // ---- ways out of a conflict: nothing typed while one runs is thrown away (the text is read again when the answer is in)
  latest.current = { body, title };
  const exclusive = async (run: () => Promise<void>) => {
    if (working.current) return;
    working.current = true;
    setResolving(true);
    try {
      await run();
    } catch (e) {
      toast.error(describeSaveError(e, "page").message);
    } finally {
      working.current = false;
      setResolving(false);
    }
  };
  const showStored = (n: Page) => {
    saver.discard();
    saver.setRev(n.rev, n.body);
    qc.setQueryData(["page", pageId], n);
    setBody(n.body);
    setTitle(n.title === "Untitled page" ? "" : n.title);
  };
  const copyPage = async (then: (copy: Page, stored: Page | null) => void, withStored: boolean) => {
    const shape = () => ({ body: latest.current.body, title: latest.current.title || page.title });
    let sent = shape();
    // the server numbers the copy's title ("(my copy)", "(my copy 2)"…) under a lock, so two copies never share one
    // (the same text asked for again, because the answer was lost, is the same copy)
    let copy = await api.createNode({ book_id: page.book_id, kind: "page", title: sent.title, copy_label: "my copy", parent_id: page.parent_id, body: sent.body, client_key: copyKey(`copy:${saverKey}`, sent.title, sent.body) });
    changedRef.current();
    for (let round = 0; round < 25; round++) {
      const stored = withStored ? await api.node(pageId) : null;
      const now = shape();
      if (now.body === sent.body) return then(copy as Page, stored);
      copy = await api.updateNode(copy.id, { body: now.body, base_rev: (copy as Page).rev });
      sent = now;
    }
    throw new Error("You are still typing — your text is in the copy; try again when you stop.");
  };
  const keepCopy = () =>
    exclusive(() =>
      copyPage((copy, stored) => {
        if (stored) showStored(stored);
        toast.success(`Your text is kept as “${copy.title}”`);
      }, true),
    );
  const takeTheirs = () =>
    exclusive(async () => {
      const asked = latest.current.body;
      const n = await api.node(pageId);
      if (latest.current.body !== asked) return void toast.warning("You kept typing, so nothing was dropped", { description: "Your text is still here. Choose again when you are done." });
      showStored(n);
    });
  const saveAsNew = () =>
    exclusive(() =>
      copyPage((copy) => {
        saver.discard();
        changedRef.current();
        toast.success(`Your text is kept as “${copy.title}”`);
        ui.navigate("book", copy.id);
      }, false),
    );
  /** Restore / accept an AI rewrite: what is typed is stored first, or the late autosave would overwrite it. */
  const settle = async () => {
    if (await saver.flush()) return true;
    toast.error("Your latest edits couldn’t be saved first, so nothing was changed. Try again in a moment.");
    return false;
  };
  const adoptStored = (p: Page) => {
    showStored(p);
    changedRef.current();
  };

  /** "Restore page": the page comes back from the trash under the same id; what was typed is saved on top of it. */
  const restoreDeleted = () =>
    exclusive(async () => {
      let back: Page;
      try {
        // a page inside a chapter or section that was deleted brings that chapter or section back with it
        back = await api.restoreDeletedNode(pageId);
      } catch (e) {
        if (!(e instanceof ApiError && e.status === 404)) throw e;
        // nothing to restore: look again before saying anything (it may be back already, or gone for good)
        const where = await api.nodeState(pageId);
        if (where.state !== "live") return void toast.error("This page was removed for good, so it can’t be restored.", { description: "Your text is kept here — use “Save as new page”." });
        back = await api.node(pageId);
      }
      saver.setRev(back.rev, back.body);
      qc.setQueryData(["page", pageId], back);
      for (const k of ["book-trash", "book-tree"]) void qc.invalidateQueries({ queryKey: [k] });
      await saver.resume(back.rev);
      toast.success(`Restored “${back.title}”`);
    });
  /** Delete = move to the trash (kept until you empty it): the last typed text is stored first, so the trashed page (and Undo) holds it. */
  const removePage = async () => {
    if (working.current) return;
    working.current = true;
    let kept = false;
    try {
      if (!(await saver.flush())) {
        // offline, refused or in conflict: the latest text could not be stored, so it is kept as a page of its own
        const copyTitle = latest.current.title || page.title;
        await api.createNode({ book_id: page.book_id, kind: "page", title: copyTitle, copy_label: "unsaved copy", parent_id: page.parent_id, body: latest.current.body, client_key: copyKey(`remove:${saverKey}`, copyTitle, latest.current.body) });
        kept = true;
        changedRef.current();
        toast.warning("Your latest text could not be saved first, so it was kept as a new page");
      }
      await api.deleteNode(pageId);
    } catch (e) {
      toast.error(deleteFailure(page.title, e), { description: kept ? "Your latest text was kept as a new page." : undefined });
      return;
    } finally {
      working.current = false;
    }
    void qc.invalidateQueries({ queryKey: ["book-trash"] }); // the "Deleted pages" sheet shows it at once
    const entry = saver.outboxEntry();
    const late = { ...entry.pending }; // typed while the delete ran: goes back into the page if it is brought back
    saver.discard();
    if (hasText(late)) writeOutbox(saverKey, entry); // and until then it waits in this browser (the start-up notice names it)
    toast(`Deleted “${page.title}”`, {
      duration: 12_000,
      action: {
        label: "Undo",
        onClick: () => tryUndo(() => api
            .restoreDeletedNode(pageId)
            .then(async (back) => {
              await putBackLate(back.id, late);
              clearOutbox(saverKey);
              void qc.invalidateQueries({ queryKey: ["book-trash"] });
              changedRef.current();
              ui.navigate("book", back.id);
            })),
      },
    });
    onDeleted();
  };

  const crumbs = breadcrumb(nodes, pageId);
  const variables = parseBlanks(body).map((b) => b.name);

  // `text` is what goes to the clipboard; hidden values are in it but are not sent to the server
  const copy = async (text: string, values: Record<string, string>) => {
    void saver.flush();
    await copyText(
      text,
      () => toast.success("Copied — paste it into Copilot", { description: `${text.length} characters` }),
      () => toast("Copy blocked by the browser", { description: "Select the text and copy it manually." }),
    );
    await api.usePage(pageId, values, body);
    void qc.invalidateQueries({ queryKey: ["page", pageId] });
  };

  return (
    <article className="page-sheet" aria-label={`Page ${number} of ${total}`}>
      <header className="sheet-top">
        <div className="crumbs">
          {crumbs.map((c) => (
            <span key={c.id}>
              {c.emoji ?? ""} {c.title} ›
            </span>
          ))}
        </div>
        <span className="page-no">
          Page {number} of {total}
        </span>
      </header>
      <div className="page-date">{new Date(page.created_at).toLocaleDateString(undefined, { weekday: "long", year: "numeric", month: "long", day: "numeric" })}</div>
      {state === "conflict" && (
        <div className="note-banner conflict" role="alert">
          <span className="grow">
            <strong>This page changed somewhere else</strong> (another tab), and your latest edits are not saved yet. Nothing has been overwritten.
          </span>
          <button className="btn sm primary" disabled={resolving} onClick={() => void keepCopy()}>
            {resolving ? "Working…" : "Keep mine as a copy"}
          </button>
          <button className="btn sm" disabled={resolving} onClick={() => void takeTheirs()}>
            Load the new version (drop my edits)
          </button>
          <button className="btn sm" disabled={resolving} onClick={() => void saver.overwriteWithMine()}>
            Overwrite with mine
          </button>
        </div>
      )}
      {keepFailing && (
        <div className="note-banner error" role="alert">
          <span className="grow">
            <strong>Text you typed earlier is not saved on the server yet.</strong> It is kept in this browser and the copy is being retried.
          </span>
          <button className="btn sm primary" onClick={() => retryKeeping(saverKey)}>
            Retry now
          </button>
        </div>
      )}
      {state === "deleted" && (
        <div className="note-banner error" role="alert">
          <span className="grow">
            <strong>This page was deleted elsewhere.</strong> Your text is still here and nothing is retried until you choose.
          </span>
          <button className="btn sm primary" disabled={resolving} onClick={() => void restoreDeleted()}>
            Restore page
          </button>
          <button className="btn sm" disabled={resolving} onClick={() => void saveAsNew()}>
            Save as new page
          </button>
        </div>
      )}
      {state === "error" && !retrying && (
        <div className="note-banner error" role="alert">
          <span className="grow">
            <strong>This page is not saved.</strong> {stateMessage}
          </span>
        </div>
      )}
      <input
        ref={titleRef}
        className="page-title"
        value={title}
        placeholder="Untitled prompt"
        aria-label="Page title"
        aria-describedby={titleCut ? "page-title-cut" : undefined}
        onChange={(e) => {
          // counted and cut by character like the server does (an emoji is one), never inside one
          const cut = titleLength(e.target.value) > MAX_TITLE ? cutTitle(e.target.value, MAX_TITLE) : e.target.value;
          setTitleCut(cut !== e.target.value);
          setTitle(cut);
          saver.queue({ title: cut || "Untitled page" });
        }}
      />
      {titleCut && (
        <p id="page-title-cut" className="faint" role="status" style={{ margin: "2px 0 0", fontSize: "0.8571rem" }}>
          The title was cut to {MAX_TITLE} characters, the longest a page title can be.
        </p>
      )}
      <textarea
        ref={bodyRef}
        className="page-body"
        value={body}
        aria-label="Prompt text"
        placeholder={"Write your prompt…\n\nTip: use {{variables}} for parts that change — you'll be asked for them when copying."}
        onChange={(e) => {
          setBody(e.target.value);
          saver.queue({ body: e.target.value });
        }}
      />
      {variables.length > 0 && (
        <div className="page-vars">
          Variables:{" "}
          {variables.map((v) => (
            <code key={v}>{`{{${v}}}`}</code>
          ))}
        </div>
      )}
      <footer className="sheet-actions">
        <button className="btn primary" onClick={() => (variables.length ? setFilling(true) : void copy(body, {}))}>
          <Clipboard /> Copy for Copilot
        </button>
        <button className="btn" onClick={() => setImproveOpen(true)}>
          <Wand2 /> Improve with AI
        </button>
        <button className="btn ghost" onClick={() => setHistoryOpen(true)}>
          <History /> History
        </button>
        <span className="sheet-actions-end">
        <span className="sheet-meta">
          {page.use_count > 0 ? `Used ${page.use_count}× · ${relativeTime(page.last_used_at!)}` : "Not used yet"}
          <span className="faint" style={keepFailing && state === "saved" ? { color: "var(--red)" } : undefined} aria-live="polite"> · {keepFailing && state === "saved" ? "Not all saved — earlier text is waiting" : state === "error" && !retrying ? "Not saved" : SAVE_LABEL[state]}</span>
          {state === "error" && (
            <button className="btn sm" style={{ marginLeft: 6 }} onClick={() => void saver.retryNow()}>
              Retry
            </button>
          )}
        </span>
        <span title="Did this prompt work well?">
          <Stars label="Prompt rating" value={page.rating} onChange={(v) => void saver.commit({ rating: v })} />
        </span>
        <button
          className="btn icon ghost danger"
          aria-label="Delete page"
          onClick={() => void removePage()}
        >
          <Trash2 />
        </button>
        </span>
      </footer>

      <Dialog open={filling} onClose={() => setFilling(false)} label="Fill in" width={640}>
        {filling && <BlankForm text={body} title="Fill in before copying" onCopy={(t, v) => { setFilling(false); void copy(t, v); }} />}
      </Dialog>
      <ImproveDialog
        open={improveOpen}
        pageId={pageId}
        body={body}
        beforeAccept={settle}
        onClose={() => setImproveOpen(false)}
        onAccepted={adoptStored}
      />
      <HistorySheet
        open={historyOpen}
        pageId={pageId}
        beforeRestore={settle}
        onClose={() => setHistoryOpen(false)}
        onRestored={adoptStored}
      />
    </article>
  );
}

/** What a suggestion changed: counted from the diff, explained by the model on request. */
function ChangeSummary({ original, improved, notes, explaining, onExplain }: { original: string; improved: string; notes: { notes: string[]; model: string } | null; explaining: boolean; onExplain: () => void }) {
  const parts = wordDiff(original, improved);
  const count = (k: string) => parts.filter((p) => p.kind === k).reduce((n, p) => n + (p.text.match(/\S+/g)?.length ?? 0), 0);
  const added = count("add");
  const removed = count("del");
  const kept = count("same");
  return (
    <div className="change-summary" aria-label="What changed">
      <div className="change-counts">
        <span className="chip green">+{added} words</span>
        <span className="chip orange">−{removed} words</span>
        <span className="chip">{kept} kept</span>
        {!notes && (
          <button className="btn sm ghost" disabled={explaining} onClick={onExplain}>
            {explaining ? <Loader2 className="spin" /> : <MessageSquareText />} Explain the changes
          </button>
        )}
      </div>
      {notes && (
        <ul className="change-notes">
          {notes.notes.map((n) => (
            <li key={n}>{n}</li>
          ))}
          <li className="faint">Explained by {notes.model} — notes quoting words found in neither version are left out.</li>
        </ul>
      )}
    </div>
  );
}

function ImproveDialog({ open, pageId, body, onClose, onAccepted, beforeAccept }: { open: boolean; pageId: string; body: string; onClose: () => void; onAccepted: (p: Page) => void; beforeAccept: () => Promise<boolean> }) {
  const { data: status } = useQuery({ queryKey: ["ai-status"], queryFn: api.aiStatus, enabled: open, staleTime: 0 }); // asked each time the panel opens: the model name is found then
  const [style, setStyle] = useState("clearer");
  const [result, setResult] = useState<Improvement | null>(null);
  const [busy, setBusy] = useState(false);
  const [live, setLive] = useState("");
  const [notes, setNotes] = useState<{ notes: string[]; model: string } | null>(null);
  const [explaining, setExplaining] = useState(false);
  const abort = useRef<AbortController | null>(null);
  useEffect(() => {
    if (!open) {
      abort.current?.abort();
      setResult(null);
      setLive("");
      setNotes(null);
    }
  }, [open]);

  const run = async () => {
    setBusy(true);
    setResult(null);
    setNotes(null);
    setLive("");
    const ctl = new AbortController();
    abort.current = ctl;
    try {
      await api.improvePageStream(
        pageId,
        style,
        body,
        (e) => {
          if (e.type === "delta") setLive((t) => t + e.text);
          else if (e.type === "done") setResult(e);
          else toast.error(e.message);
        },
        ctl.signal,
      );
    } catch (e) {
      if (!ctl.signal.aborted) toast.error((e as Error).message);
    } finally {
      setBusy(false);
      setLive("");
      abort.current = null;
    }
  };

  const explain = async () => {
    if (!result) return;
    setExplaining(true);
    try {
      setNotes(await api.explainChanges(result.original, result.improved));
    } catch (e) {
      toast.error((e as Error).message);
    } finally {
      setExplaining(false);
    }
  };

  return (
    <Dialog open={open} onClose={onClose} label="Improve with local AI" width={960}>
      <div className="improve">
        <div className="lc-head">
          <Sparkles size={18} />
          <h3>Improve with local AI</h3>
          <span className={cx("chip", status?.reachable ? "green" : "orange")} style={{ marginLeft: "auto" }}>
            {status?.enabled ? `${status.provider} · ${status.model}${status.reachable ? "" : " · not reachable"}` : "Local AI off"}
          </span>
          <button className="btn icon ghost" aria-label="Close" onClick={onClose}>
            <X />
          </button>
        </div>
        {!status?.enabled && (
          <div className="ai-off">
            <strong>Runs entirely on your machine — nothing is sent to the cloud.</strong>
            <ol>
              <li>Start a local model server — llama.cpp, vLLM, Ollama or LM Studio.</li>
              <li>
                Point the app at it in <strong>Settings → Local AI</strong> (e.g. <code>http://127.0.0.1:8080/v1</code>), test and apply.
              </li>
            </ol>
            <span className="faint">Your original prompt is never overwritten — every suggestion is kept as a version.</span>
          </div>
        )}
        <div className="style-chips" role="radiogroup" aria-label="Improvement style">
          {STYLES.map((s) => (
            <button key={s.id} role="radio" aria-checked={style === s.id} className={cx("style-chip", style === s.id && "on")} onClick={() => setStyle(s.id)} title={s.hint}>
              <strong>{s.label}</strong>
              <span>{s.hint}</span>
            </button>
          ))}
        </div>
        <div style={{ display: "flex", gap: 8 }}>
          <button className="btn primary" disabled={busy || !status?.enabled} onClick={() => void run()}>
            <Wand2 /> {busy ? (live ? "Writing…" : "Thinking…") : result ? "Try again" : "Improve"}
            {busy && !live && <Waited />}
          </button>
          {busy && (
            <button className="btn ghost" onClick={() => abort.current?.abort()}>
              Stop
            </button>
          )}
          {result && (
            <span className="faint" style={{ fontSize: "0.857rem", alignSelf: "center" }}>
              {result.model} · {result.template} · {(result.latency_ms / 1000).toFixed(1)} s
            </span>
          )}
        </div>
        {busy && !result && (
          <div className="compare">
            <section>
              <div className="section-label">Original</div>
              <pre>{body}</pre>
            </section>
            <section aria-live="polite">
              <div className="section-label">Suggestion · writing</div>
              <pre className="streaming">
                {live}
                <span className="caret" aria-hidden />
              </pre>
            </section>
          </div>
        )}
        {result && (
          <>
            <div className="compare">
              <section>
                <div className="section-label">Original</div>
                <pre>{result.original}</pre>
              </section>
              <section>
                <div className="section-label">Suggestion · changes highlighted</div>
                <pre>
                  {wordDiff(result.original, result.improved).map((p, i) =>
                    p.kind === "del" ? null : (
                      <span key={i} className={p.kind === "add" ? "diff-add" : undefined}>
                        {p.text}
                      </span>
                    ),
                  )}
                </pre>
              </section>
            </div>
            <ChangeSummary original={result.original} improved={result.improved} notes={notes} explaining={explaining} onExplain={() => void explain()} />
            <div className="lc-foot">
              <span className="faint" style={{ fontSize: "0.857rem" }}>
                Saved as version {result.version}. Accepting keeps the original in History.
              </span>
              <button
                className="btn"
                onClick={async () => {
                  await navigator.clipboard.writeText(result.improved).catch(() => undefined);
                  toast.success("Suggestion copied");
                }}
              >
                <Clipboard /> Copy suggestion
              </button>
              <button
                className="btn primary"
                onClick={async () => {
                  if (!(await beforeAccept())) return;
                  const p = await api.acceptVersion(pageId, result.version);
                  onAccepted(p);
                  toast.success("Suggestion accepted", { description: "The original is still in History." });
                  onClose();
                }}
              >
                Use suggestion
              </button>
            </div>
          </>
        )}
      </div>
    </Dialog>
  );
}

const SOURCE_LABEL: Record<string, string> = { original: "Original", edited: "Saved", ai: "AI suggestion", used: "Copied", restored: "Restored" };

function HistorySheet({ open, pageId, onClose, onRestored, beforeRestore }: { open: boolean; pageId: string; onClose: () => void; onRestored: (p: Page) => void; beforeRestore: () => Promise<boolean> }) {
  const { data: versions = [] } = useQuery({ queryKey: ["page-versions", pageId], queryFn: () => api.pageVersions(pageId), enabled: open });
  const [sel, setSel] = useState<number | null>(null);
  const current = versions.find((v) => v.version === sel) ?? versions[0];
  return (
    <Sheet open={open} onClose={onClose} label="Prompt history">
      <div className="sheet-head">
        <History size={16} />
        <strong style={{ fontWeight: 600 }}>History</strong>
        <span className="faint" style={{ fontSize: "0.857rem" }}>
          {versions.length} versions
        </span>
        <button className="btn icon ghost" style={{ marginLeft: "auto" }} aria-label="Close" onClick={onClose}>
          <X />
        </button>
      </div>
      <div style={{ display: "grid", gridTemplateColumns: "13rem 1fr", minHeight: 0, flex: 1 }}>
        <div style={{ borderRight: "1px solid var(--border)", overflowY: "auto", padding: 8 }}>
          {versions.map((v) => (
            <button key={v.version} className={cx("note-item", current?.version === v.version && "active")} onClick={() => setSel(v.version)}>
              <span className="n-title">
                v{v.version} · {SOURCE_LABEL[v.source]}
              </span>
              <span className="n-meta">{relativeTime(v.created_at)}</span>
            </button>
          ))}
        </div>
        <div style={{ overflowY: "auto", padding: "16px 20px" }}>
          {current && (
            <>
              <div className="faint" style={{ fontSize: "0.857rem", marginBottom: 8 }}>
                {SOURCE_LABEL[current.source]} · {new Date(current.created_at).toLocaleString()}
                {current.model && ` · ${current.model}`}
                {current.note && ` · ${current.note}`}
              </div>
              <pre className="history-text">{current.body || "(empty)"}</pre>
              <button
                className="btn primary"
                onClick={async () => {
                  if (!(await beforeRestore())) return;
                  const p = await api.restorePage(pageId, current.version);
                  onRestored(p);
                  toast.success(`Restored version ${current.version}`);
                  onClose();
                }}
              >
                <History /> Restore this version
              </button>
            </>
          )}
        </div>
      </div>
    </Sheet>
  );
}


/** Read-only right-hand page of the spread; click to turn to it. */
function FacingPage({ id, number, total, onOpen }: { id: string; number: number; total: number; onOpen: () => void }) {
  const { data: page } = useQuery({ queryKey: ["page", id], queryFn: () => api.node(id) });
  return (
    <button className="page-sheet facing" onClick={onOpen} aria-label={`Open page ${number}: ${page?.title ?? ""}`}>
      <header className="sheet-top">
        <span />
        <span className="page-no">
          Page {number} of {total}
        </span>
      </header>
      {page && (
        <>
          <div className="page-date">{new Date(page.created_at).toLocaleDateString(undefined, { weekday: "long", year: "numeric", month: "long", day: "numeric" })}</div>
          <div className="page-title">{page.title}</div>
          <div className="page-body facing-body">{page.body || "—"}</div>
        </>
      )}
      <span className="facing-hint">Click to turn the page →</span>
    </button>
  );
}
