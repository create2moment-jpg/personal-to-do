import { useQuery, useQueryClient } from "@tanstack/react-query";
import { type Editor, EditorContent, useEditor } from "@tiptap/react";
import { Selection } from "@tiptap/pm/state";
import { NoteAssist } from "../components/NoteAssist";
import { NoteConnections } from "../components/NoteConnections";
import { NoteGraph } from "../components/NoteGraph";
import { NoteTagEditor, onShowTag, TagBrowser } from "../components/NoteTags";
import { filterSlash, NoteEmbeds, slashQuery, type SlashCommand } from "../components/noteBlocks";
import { BesidePicker, NotesSplit } from "../components/NotesSplit";
import { effectiveBeside, loadBeside, saveBeside, wantsBeside } from "../components/notesSplit";
import { refreshWikiLinks, titleKey, type WikiLinkStorage } from "../components/wikilink";
import { toSvg } from "../lib/board";
import { RAW_CHANGE_EVENT, type RawChangeDetail } from "../components/noteRawMarkdown";
import { guardMarkdown } from "../lib/noteGuard";
import { detectLayout, editorText, joinFrontMatter, type Layout, noteExtensions, splitFrontMatter, withLayout } from "../lib/noteMarkdown";
import { adopt, type Changes, claimOutboxes, describeSaveError, followServer, hookUnload, NoteSaver, peekOutboxes, saverFor, type SaveState, setSecretNote, writeOutbox } from "../lib/noteSaver";
import { planRecovery } from "../lib/noteRecover";
import { createNoteCopy, discardSeen, firstLines, readableCopiesGone, showNote, stillKept } from "../lib/lockedCopy";
import { copyKey, keepUntilStored, RECOVER_EVENT, retryKeeping, useKeepFailing } from "../lib/recoveryCopy";
import { explainUnsupported, imageFiles, insertImages, unsupportedImages } from "../lib/noteImages";
import { ImportReview } from "../components/noteImport";
import { NoteTrashButton } from "../components/noteTrash";
import "../styles/notes-fixes.css";
import { motion } from "framer-motion";
import {
  Bold,
  BookOpen,
  ChevronLeft,
  Briefcase,
  Code,
  FileText,
  Heading1,
  Heading2,
  History,
  Lock,
  LockOpen,
  Italic,
  Lightbulb,
  List,
  ListChecks,
  ListOrdered,
  NotebookPen,
  Plus,
  Quote,
  Search,
  Star,
  Trash2,
  Users,
  Wrench,
  X,
  FolderKanban,
  GraduationCap,
  LayoutTemplate,
  LayoutDashboard,
  FolderSync,
  Network,
  type LucideIcon,
} from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { toast } from "sonner";
import { EmptyState, Sheet } from "../components/primitives";
import { api, type ImportReport } from "../lib/api";
import { startNoteDrag } from "../lib/drop";
import { ensureUnlocked, onUnlocked, requestUnlock } from "../lib/lock";
import { useNoteList, useSettled } from "../lib/noteList";
import { keys, useNotes } from "../lib/queries";
import type { Note, NoteKind, NoteVersion } from "../lib/types";
import { useUi } from "../lib/ui-store";
import { cx, relativeTime, wordDiff } from "../lib/util";
import { apiFetch } from "../lib/bind";

export const KIND_META: Record<NoteKind, { label: string; icon: LucideIcon }> = {
  general: { label: "Note", icon: FileText },
  journal: { label: "Journal", icon: BookOpen },
  meeting: { label: "Meeting", icon: Users },
  technical: { label: "Technical", icon: Wrench },
  project: { label: "Project", icon: FolderKanban },
  idea: { label: "Idea", icon: Lightbulb },
  learning: { label: "Learning", icon: GraduationCap },
  career_evidence: { label: "Career evidence", icon: Briefcase },
  template: { label: "Template", icon: LayoutTemplate },
};

const GRAPH = "~graph";

/** Open a note by title — or create it, like clicking an unresolved [[link]] in Obsidian. */
function useOpenByTitle() {
  const ui = useUi();
  const qc = useQueryClient();
  return async (title: string, open?: (id: string) => void) => {
    const go = open ?? ((id: string) => ui.navigate("notes", id));
    if (title.toLowerCase().startsWith("board:")) {
      const name = title.slice(6).trim();
      const boards = qc.getQueryData<{ id: string; title: string }[]>(["boards"]) ?? (await api.boards());
      const b = boards.find((x) => titleKey(x.title) === titleKey(name));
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

/** Words after `#/notes/` that are pages of the API, not notes: they show "Not found" instead of trying to open a note. */
const NOT_NOTES = new Set(["titles", "tags", "trash", "export.zip", "import", "files", "search", "connections"]);

export function NotesView({ noteId: routeId }: { noteId?: string }) {
  const noteId = routeId === "graph" ? GRAPH : routeId; // `#/notes/graph` is the graph
  const notFound = !!routeId && NOT_NOTES.has(routeId);
  const ui = useUi();
  const qc = useQueryClient();
  const [kind, setKind] = useState<NoteKind | undefined>();
  const [filter, setFilter] = useState("");
  const [tag, setTag] = useState<string | undefined>();
  const [starredOnly, setStarredOnly] = useState(false);
  const settledFilter = useSettled(filter);
  const list = useNoteList(kind, tag, starredOnly, settledFilter);
  const shown = list.notes;
  useEffect(() => onShowTag((t) => (setTag(t), setKind(undefined), setStarredOnly(false))), []);
  const openByTitle = useOpenByTitle();

  // The note shown beside the main one (the main one lives in the URL). Remembered per browser.
  const [beside, setBeside] = useState<string | null>(() => loadBeside());
  const [swap, setSwap] = useState<{ from: string; to: string } | null>(null);
  const besideRaw = swap && noteId === swap.to ? swap.from : beside; // a swap is one visual step, so neither pane remounts
  const besideId = effectiveBeside(noteId, besideRaw, GRAPH);
  useEffect(() => {
    if (swap && noteId === swap.to) (setBeside(swap.from), setSwap(null));
    else if (swap && noteId !== swap.from) setSwap(null); // navigated elsewhere before the swap landed
    else if (beside && beside === noteId) setBeside(null); // the main pane took over that note (or it was promoted)
  }, [swap, beside, noteId]);
  useEffect(() => saveBeside(beside), [beside]);
  const canBeside = !!noteId && noteId !== GRAPH;
  const openBeside = (id: string) => id !== noteId && setBeside(id);
  const onGone = useCallback(() => setBeside(null), []);

  // the next page loads when the end of the list scrolls into view
  const more = useRef<HTMLDivElement>(null);
  const { hasNextPage, isFetchingNextPage, fetchNextPage } = list;
  useEffect(() => {
    const el = more.current;
    if (!el || !hasNextPage || typeof IntersectionObserver === "undefined") return;
    const io = new IntersectionObserver((hits) => hits.some((h) => h.isIntersecting) && !isFetchingNextPage && void fetchNextPage(), { rootMargin: "200px" });
    io.observe(el);
    return () => io.disconnect();
  }, [hasNextPage, isFetchingNextPage, fetchNextPage, shown.length]);

  const [creating, setCreating] = useState(false);
  const create = async () => {
    if (creating) return;
    setCreating(true);
    try {
      const n = await api.createNote({ title: "", kind: kind ?? "general", tags: tag ? [tag] : [] });
      freshNotes.set(n.id, Date.now());
      focusTitleFor = n.id; // the title field takes focus, so typing goes into the note (not onto the button)
      void qc.invalidateQueries({ queryKey: ["notes"] });
      ui.navigate("notes", n.id);
    } catch (e) {
      toast.error((e as Error).message);
    } finally {
      setCreating(false);
    }
  };

  return (
    <div className="notes-layout" data-pane={noteId ? "detail" : "list"}>
      <button className="notes-back btn sm ghost" aria-label="Back to the notes list" onClick={() => ui.navigate("notes")}>
        <ChevronLeft /> Notes
      </button>
      <aside className="notes-sidebar">
        <div className="notes-sidebar-head">
          <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", flexWrap: "wrap", gap: 6 }}>
            <h1 className="page-title" style={{ fontSize: "1.4286rem" }}>
              Notes
            </h1>
            <div style={{ display: "flex", gap: 4, flexWrap: "wrap", justifyContent: "flex-end", marginLeft: "auto" }}>
              <button className={cx("btn sm", noteId === GRAPH ? "primary" : "ghost")} onClick={() => ui.navigate("notes", GRAPH)} title="Graph of linked notes">
                <Network /> Graph
              </button>
              <TemplateMenu />
              <NoteTrashButton />
              <VaultMenu />
              <button className="btn sm primary" style={{ whiteSpace: "nowrap", flexShrink: 0 }} onClick={create}>
                <Plus /> New
              </button>
            </div>
          </div>
          <div className="search-input" style={{ maxWidth: "none" }}>
            <Search />
            <input className="input" aria-label="Filter notes" placeholder="Filter notes" value={filter} onChange={(e) => setFilter(e.target.value)} />
          </div>
        </div>
        <div className="notes-filter" role="group" aria-label="Filter by kind">
          <button className="filter-chip" aria-pressed={!kind && !starredOnly && !tag} onClick={() => (setKind(undefined), setStarredOnly(false), setTag(undefined))}>
            All
          </button>
          <button className="filter-chip" aria-pressed={starredOnly} onClick={() => setStarredOnly(!starredOnly)}>
            <Star /> Starred
          </button>
          {(["idea", "journal", "meeting", "technical", "learning", "career_evidence", "template"] as NoteKind[]).map((k) => {
            const M = KIND_META[k];
            return (
              <button key={k} className="filter-chip" aria-pressed={kind === k} onClick={() => setKind(kind === k ? undefined : k)}>
                <M.icon /> {k === "idea" ? "Ideas" : M.label}
              </button>
            );
          })}
        </div>
        <TagBrowser value={tag} onChange={setTag} />
        <div className="notes-items">
          {shown.map((n) => {
            const M = KIND_META[n.kind];
            return (
              <button
                key={n.id}
                className={cx("note-item", n.id === noteId && "active")}
                onClick={(e) => (canBeside && wantsBeside(e, true) ? openBeside(n.id) : ui.navigate("notes", n.id))}
                draggable
                onDragStart={(e) => startNoteDrag(e, n.id, n.title)}
                title="Ctrl/Cmd+click to open beside the current note. Drag onto Prompt Book in the sidebar to turn it into a prompt page"
              >
                <span className="n-title">
                  {n.starred && <Star size={12} className="n-star" aria-label="Starred" />}
                  {n.locked && <Lock size={12} className="n-lock" aria-label="Locked" />}
                  {n.title}
                </span>
                <span className="n-meta">
                  <M.icon /> {M.label} · {relativeTime(n.updated_at)}
                </span>
              </button>
            );
          })}
          {hasNextPage && (
            <div ref={more} className="notes-more">
              <button className="btn sm ghost" disabled={isFetchingNextPage} onClick={() => void fetchNextPage()}>
                {isFetchingNextPage ? "Loading…" : `Load more (${shown.length} of ${list.total})`}
              </button>
            </div>
          )}
          {shown.length > 0 && !hasNextPage && list.total > 12 && (
            <div className="faint notes-count" aria-live="polite">
              {list.total} note{list.total === 1 ? "" : "s"}
            </div>
          )}
          {shown.length === 0 && !list.isFetching && (
            <div className="faint" style={{ padding: 14, fontSize: "0.9286rem" }}>
              {settledFilter.trim() ? `No notes titled like “${settledFilter.trim()}”.` : tag ? `No notes tagged #${tag}.` : starredOnly ? "Star a note (☆ in its toolbar) to keep it here." : "No notes here yet."}
            </div>
          )}
        </div>
      </aside>
      {noteId === GRAPH ? (
        <div className="editor-wrap">
          <div className="doc graph-page">
            <h1 className="page-title" style={{ fontSize: "1.4rem", marginBottom: 6 }}>
              Graph
            </h1>
            <p className="faint" style={{ marginTop: 0 }}>Every note and the [[links]] between them. Hover to highlight neighbours; click to open; drag to pin, double-click to release.</p>
            <NoteGraph height={620} onOpen={(id, ghost) => (id ? ui.navigate("notes", id) : ghost && void openByTitle(ghost))} />
          </div>
        </div>
      ) : notFound ? (
        <div className="doc" role="alert">
          <h1 className="page-title" style={{ fontSize: "1.4rem" }}>
            Not found
          </h1>
          <p className="faint">There is no note called “{routeId}”. Pick a note from the list, or open the graph or the trash from the toolbar.</p>
        </div>
      ) : noteId ? (
        <NotesSplit
          main={noteId}
          beside={besideId}
          onGone={onGone}
          onSwap={() => {
            if (!besideId) return;
            setSwap({ from: noteId, to: besideId });
            ui.navigate("notes", besideId);
          }}
          onClose={(role) => {
            if (role === "beside") setBeside(null);
            else if (besideId) ui.navigate("notes", besideId); // the beside note becomes the main pane
          }}
          render={(id, role) => (
            <NoteGate
              noteId={id}
              beside={role === "beside"}
              onOpenHere={role === "beside" ? (nid) => nid !== noteId && setBeside(nid) : undefined}
              onOpenBeside={openBeside}
              onDeleted={() => (role === "beside" ? setBeside(null) : besideId ? ui.navigate("notes", besideId) : ui.navigate("notes"))}
            />
          )}
        />
      ) : (
        <div className="editor-wrap">
          <div style={{ height: "100%", display: "grid", placeItems: "center" }}>
            <EmptyState icon={NotebookPen} title="Your second brain">
              Pick a note on the left or create one. Markdown shortcuts work as you type — <code>#</code> heading, <code>-</code> list, <code>[ ]</code> checklist.
              <div style={{ display: "flex", gap: 8, justifyContent: "center", marginTop: 14 }}>
                <button className="btn primary" onClick={() => void create()}>
                  <Plus /> New note
                </button>
                <button className="btn" onClick={() => window.dispatchEvent(new Event("ppos-notes-import"))}>
                  <FolderSync /> Import from Obsidian
                </button>
              </div>
            </EmptyState>
          </div>
        </div>
      )}
    </div>
  );
}

/** What an editor needs to know about the pane it sits in. Without them it is the single/main pane. */
interface PaneProps {
  beside?: boolean;
  /** Open a note in this pane (the beside pane replaces its note; the main pane navigates). */
  onOpenHere?: (id: string) => void;
  /** Open a note in the beside pane. */
  onOpenBeside?: (id: string) => void;
  /** This note was deleted from its pane. */
  onDeleted?: () => void;
}

/** A locked note shows a lock panel until the password is entered. */
function NoteGate({ noteId, ...pane }: { noteId: string } & PaneProps) {
  const qc = useQueryClient();
  const { data: note, isError } = useQuery({ queryKey: keys.note(noteId), queryFn: () => api.note(noteId), retry: false });
  useEffect(() => showNote(noteId), [noteId]);
  if (note?.locked) setSecretNote(noteId, true); // the locked panel learns it too
  if (isError && !note)
    return (
      <div className="doc" role="alert">
        <h1 className="page-title" style={{ fontSize: "1.4rem" }}>
          Not found
        </h1>
        <p className="faint">This note doesn’t exist (any more). It may be in the trash, or the link is wrong.</p>
      </div>
    );
  if (!note || !note.kind) return <div className="doc faint">Loading…</div>;
  if (note.sealed)
    return (
      <div className="locked-panel" role="region" aria-label="Locked note">
        <Lock size={28} />
        <h2>{note.title}</h2>
        <p className="faint">This note is locked. Its text is encrypted on this computer.</p>
        <button
          className="btn primary"
          onClick={async () => {
            if (await requestUnlock()) void qc.invalidateQueries({ queryKey: keys.note(noteId) });
          }}
        >
          <LockOpen /> Unlock
        </button>
      </div>
    );
  return <NoteEditor noteId={noteId} {...pane} />;
}

// no leading blank lines: deleting a raw block that began the note leaves its (empty) line before the next block, which reads back as nothing
const markdownOf = (ed: Editor) => (ed.storage as { markdown: { getMarkdown: () => string } }).markdown.getMarkdown().replace(/^\n+/, "");

/** Set by "New": the title field of that note takes focus when it opens (so typing never lands on the button). */
let focusTitleFor: string | null = null;
/** Notes made by "New" in this session (id → when): one still empty and untitled when left is removed again. */
const freshNotes = new Map<string, number>();

/** A save went through: the stored note is the truth for everything that shows it. */
function afterSave(qc: ReturnType<typeof useQueryClient>, n: Note) {
  void qc.cancelQueries({ queryKey: keys.note(n.id) }); // a refetch that started before this save would bring the older text back
  qc.setQueryData(keys.note(n.id), n);
  for (const k of ["notes", "note-titles", "note-connections", "note-graph"]) void qc.invalidateQueries({ queryKey: [k] });
  void qc.invalidateQueries({ queryKey: keys.versions(n.id) });
  if (n.links_updated) {
    void qc.invalidateQueries({ queryKey: ["note"] }); // notes whose [[links]] were rewritten: any open pane reloads them
    toast.success(`Updated links in ${n.links_updated} note${n.links_updated === 1 ? "" : "s"}`, { description: "Every [[link]] to the old title now points here." });
  }
  if (n.links_locked) toast.warning(`${n.links_locked} locked note${n.links_locked === 1 ? "" : "s"} can’t be checked`, { description: "If they link to the old title, unlock them to update those links." });
}

function NoteEditor({ noteId, ...pane }: { noteId: string } & PaneProps) {
  const ui = useUi();
  const paneRef = useRef(pane);
  paneRef.current = pane;
  const goHere = (id: string) => (pane.onOpenHere ? pane.onOpenHere(id) : ui.navigate("notes", id));
  const qc = useQueryClient();
  const { data: note } = useQuery({ queryKey: keys.note(noteId), queryFn: () => api.note(noteId), refetchInterval: 8000 }); // another tab or pane may change it
  if (note) setSecretNote(noteId, !!note.locked); // before anything can be typed: a locked note's text is never stored in the browser
  const [title, setTitle] = useState<string | null>(null);
  const titleDraft = useRef<string | null>(null); // typed in the title field, not committed yet
  const titleInput = useRef<HTMLTextAreaElement>(null);
  const [historyOpen, setHistoryOpen] = useState(false);
  const [restoring, setRestoring] = useState(false);
  const frontRef = useRef(""); // the note's own `---` YAML block: kept verbatim, not shown as text
  const tailRef = useRef(""); // the closing newline(s) of the note, written back as they were
  const layoutRef = useRef<Layout>({ bom: false, crlf: false }); // a byte-order mark and Windows line endings are written back as they were
  const [front, setFront] = useState("");
  const lossy = useRef(false);

  const saver = useMemo(
    () =>
      saverFor<Note>(
        noteId,
        () =>
          new NoteSaver<Note>(noteId, {
            stored: () => api.note(noteId),
            send: (changes, o) => api.updateNote(noteId, { ...(changes as Partial<Note>), snapshot: o.snapshot || undefined, base_rev: o.baseRev, reason: o.reason }, o.unloading),
            onSaved: (n) => afterSave(qc, n),
          }),
      ),
    [noteId, qc],
  );
  const state: SaveState = useSyncExternalStore(saver.subscribe, () => saver.state);
  const saveMessage = useSyncExternalStore(saver.subscribe, () => saver.message);
  if (note) saver.label = note.title; // the outbox entry remembers it, to name this note's waiting text after it is purged
  useEffect(() => hookUnload(), []);
  useEffect(() => onUnlocked(() => void saver.retryNow()), [saver]); // save what was typed while it locked
  useEffect(() => {
    if (saver.state === "error" || saver.hasPending) void saver.retryNow(); // text kept from an earlier visit that could not be stored
  }, [saver]);

  const bodyOf = (ed: Editor) => withLayout(joinFrontMatter(frontRef.current, markdownOf(ed), tailRef.current), layoutRef.current);
  // Text left in the outbox by another tab that closed or crashed, or by an earlier load of this one: put back into the
  // note when the note is still as it was typed on top of; otherwise kept as a note of its own. Never silently dropped.
  const locking = useRef(false); // "Lock" was pressed: a copy made from now on is locked too
  const recover = () => {
    if (!note || note.sealed) return;
    const idle = !saver.hasPending && !saver.saving && saver.state === "saved";
    for (const r of claimOutboxes(noteId, { ownIsLeftover: idle })) {
      const plan = planRecovery(r.entry, note, saver.hasPending || saver.saving);
      if (plan.kind === "drop") r.done();
      else if (plan.kind === "queue") {
        // a locked note gets no new browser copy, so the old one is only removed once the text is saved
        if (!note.locked) r.done();
        else saver.whenSaved(r.done); // however many tries it takes
        saver.setRev(note.rev, note.body);
        saver.queue(plan.changes);
        writeOutbox(noteId, saver.outboxEntry()); // in this tab's own entry right away, in case this tab is killed too
        if (note.locked) void saver.flush();
        toast.success("Text you typed before the page closed was restored", { description: "It is being saved now." });
      } else {
        // the entry is only removed once the copy is stored; until then it is retried (and the note says so instead of "Saved")
        let lockIt = false; // once a try asked for a locked copy, every later one does
        void keepUntilStored({
          cancelled: () => !stillKept(r.key),
          id: `recover:${r.key}`,
          scope: noteId,
          what: "a new note",
          create: () => {
            lockIt ||= locking.current;
            return createNoteCopy(noteId, { title: note.title, copy_label: "unsaved copy", body: plan.body, client_key: copyKey(`recover:${r.key}`, plan.body), ...(lockIt ? { locked: true } : {}) });
          },
        }).then((stored) => {
          if (!stored) return r.release();
          r.done();
          void qc.invalidateQueries({ queryKey: ["notes"] });
          toast.warning(`“${note.title}” changed after you left; the text you typed was kept as a new note`, { duration: 10_000 });
        });
      }
    }
  };
  useMemo(recover, [note?.id, note?.sealed, saver]); // eslint-disable-line react-hooks/exhaustive-deps
  const [leftSource, setLeftSource] = useState(0); // bumped when the cursor leaves a raw block's source field: a remote change that waited can be loaded now
  const recoverRef = useRef(recover);
  recoverRef.current = recover;
  useEffect(() => {
    // the recovery panel's "Open" on a note that is already open: look for text left for it again
    const on = (e: Event) => {
      if ((e as CustomEvent<{ scope: string }>).detail?.scope === noteId) recoverRef.current();
    };
    window.addEventListener(RECOVER_EVENT, on);
    return () => window.removeEventListener(RECOVER_EVENT, on);
  }, [noteId]);
  const keepFailing = useKeepFailing(noteId);
  const initial = useMemo(() => {
    const whole = saver.unconfirmedBody ?? note?.body ?? "";
    layoutRef.current = detectLayout(whole);
    const sp = splitFrontMatter(editorText(whole));
    frontRef.current = sp.front;
    tailRef.current = sp.tail;
    return guardMarkdown(sp.text); // blocks the editor cannot hold exactly stay as written
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [note?.id, saver]);
  useEffect(() => setFront(frontRef.current), [note?.id]);

  /** The title field's text becomes the note's title: on blur or Enter, once, so a rename rewrites links from the original title to the final one. */
  const commitTitle = useCallback(
    async (opts?: { confirmDup?: boolean }) => {
      const draft = titleDraft.current;
      if (draft === null) return;
      titleDraft.current = null;
      const next = draft.split(/\s+/).filter(Boolean).join(" ") || "Untitled";
      const stored = qc.getQueryData<Note>(keys.note(noteId))?.title;
      if (next === stored) return;
      const titles = qc.getQueryData<{ id: string; title: string }[]>(["note-titles"]) ?? [];
      if (opts?.confirmDup !== false && next !== "Untitled" && titles.some((t) => t.id !== noteId && titleKey(t.title) === titleKey(next))) {
        if (!window.confirm(`Another note is already called “${next}”, so [[${next}]] would be ambiguous. Keep this title anyway?`)) {
          setTitle(stored === "Untitled" ? "" : (stored ?? ""));
          return;
        }
      }
      await saver.commit({ title: next });
    },
    [noteId, qc, saver],
  );
  const commitRef = useRef(commitTitle);
  commitRef.current = commitTitle;

  const { data: aiStatus } = useQuery({ queryKey: ["ai-status"], queryFn: api.aiStatus, staleTime: 60_000 });
  const { data: titlesData } = useQuery({ queryKey: ["note-titles"], queryFn: api.noteTitles, staleTime: 5_000, refetchOnWindowFocus: true });
  const { data: boardsData } = useQuery({ queryKey: ["boards"], queryFn: api.boards, staleTime: 60_000 });
  // boards take part in [[ ]] as "board:<title>" — autocomplete, colours and clicks all just work
  const titles = useMemo(
    () => [...(titlesData ?? []), ...(boardsData ?? []).map((b) => ({ id: `board:${b.id}`, title: `board:${b.title}`, kind: "board", updated_at: b.updated_at }))],
    [titlesData, boardsData],
  );
  const openByTitle = useOpenByTitle();
  const openRef = useRef(openByTitle);
  openRef.current = openByTitle;
  const flushRef = useRef(() => void saver.flush());
  flushRef.current = () => void saver.flush();
  const editorRef = useRef<Editor | null>(null);
  const [slash, setSlash] = useState<{ query: string; from: number; to: number; left: number; top: number; index: number } | null>(null);
  const [suggest, setSuggest] = useState<{ query: string; from: number; to: number; left: number; top: number; index: number } | null>(null);
  const editor = useEditor(
    {
      extensions: noteExtensions({ placeholder: "Start writing… use # for headings, - for lists, [ ] for checklists" }),
      content: initial,
      editable: true,
      editorProps: {
        attributes: { "aria-label": "Note text", "aria-multiline": "true", role: "textbox" },
        // a screenshot on the clipboard or a picture file dropped in: stored on the server, linked as ![](…)
        handlePaste: (_view, event) => {
          const files = imageFiles(event.clipboardData);
          const odd = unsupportedImages(event.clipboardData);
          if (!files.length && odd.length) {
            event.preventDefault();
            explainUnsupported(odd);
            return true;
          }
          if (!files.length || !editorRef.current) return false;
          event.preventDefault();
          void insertImages(editorRef.current, files);
          return true;
        },
        handleDrop: (view, event) => {
          const files = imageFiles((event as DragEvent).dataTransfer);
          const odd = unsupportedImages((event as DragEvent).dataTransfer);
          if (!files.length && odd.length) {
            event.preventDefault();
            explainUnsupported(odd);
            return true;
          }
          if (!files.length || !editorRef.current) return false;
          event.preventDefault();
          const at = view.posAtCoords({ left: (event as DragEvent).clientX, top: (event as DragEvent).clientY })?.pos;
          void insertImages(editorRef.current, files, at);
          return true;
        },
      },
      onUpdate: ({ editor: ed }) => {
        if (lossy.current) {
          lossy.current = false;
          saver.armSnapshot(); // a note written elsewhere is about to be rewritten by the editor: keep the original in History
        }
        saver.queue({ body: bodyOf(ed) });
      },
      onSelectionUpdate: ({ editor: ed }) => {
        // [[ autocomplete: the text typed since the last "[[" on this line
        const { $from, empty } = ed.state.selection;
        const before = empty ? $from.parent.textBetween(0, $from.parentOffset, undefined, "￼") : "";
        // "/" menu: a slash that starts a word, outside code blocks
        const sq = $from.parent.type.name === "codeBlock" ? null : slashQuery(before);
        if (sq === null || !filterSlash(sq).length) setSlash((s) => (s === null ? s : null));
        else {
          const c = ed.view.coordsAtPos($from.pos);
          setSlash((s) => ({ query: sq, from: $from.pos - sq.length - 1, to: $from.pos, left: c.left, top: c.bottom + 4, index: s && s.query === sq ? s.index : 0 }));
        }
        const m = /\[\[([^[\]|#\n]{0,60})$/.exec(before);
        if (!m) return setSuggest((s) => (s === null ? s : null));
        const c = ed.view.coordsAtPos($from.pos);
        setSuggest((s) => ({ query: m[1]!, from: $from.pos - m[1]!.length, to: $from.pos, left: c.left, top: c.bottom + 4, index: s && s.query === m[1] ? s.index : 0 }));
      },
    },
    [note?.id],
  );

  editorRef.current = editor;

  // Was this note read back exactly as stored? If not, the first edit will rewrite it: arm the "keep the original in History" snapshot.
  useEffect(() => {
    if (!editor || !note || note.sealed) return;
    lossy.current = bodyOf(editor).trimEnd() !== (saver.unconfirmedBody ?? note.body).trimEnd();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [editor, note?.id]);

  // Label task checkboxes with their text (they come without a name).
  useEffect(() => {
    if (!editor) return;
    const label = () =>
      editor.view.dom.querySelectorAll<HTMLInputElement>('li[data-type="taskItem"] > label input[type="checkbox"]').forEach((box) => {
        const text = box.closest("li")?.querySelector("div")?.textContent?.trim();
        box.setAttribute("aria-label", text ? `Done: ${text.slice(0, 80)}` : "Done");
      });
    label();
    editor.on("update", label);
    return () => void editor.off("update", label);
  }, [editor]);

  // A picture the page may not load (other sites' images are blocked on purpose) shows as a clear placeholder, not a broken icon.
  useEffect(() => {
    if (!editor) return;
    const dom = editor.view.dom;
    const mark = (img: HTMLImageElement) => {
      if (img.classList.contains("img-blocked")) return;
      let host = "";
      try {
        host = new URL(img.src, location.href).host;
      } catch {
        /* a relative or odd address */
      }
      img.classList.add("img-blocked");
      img.setAttribute("data-host", host && host !== location.host ? host : "this page");
      img.title = host && host !== location.host ? `Picture from ${host}: not loaded, to keep your notes private. Save the picture and drop it into the note to keep it here.` : "This picture could not be loaded.";
      if (!img.alt) img.alt = host ? `Picture from ${host} (not loaded)` : "Picture (not loaded)";
    };
    const broken = (e: Event) => e.target instanceof HTMLImageElement && mark(e.target);
    // a picture that failed before this listener was there (the note opened with it) is found by looking
    const sweep = () => dom.querySelectorAll("img").forEach((img) => img.complete && img.naturalWidth === 0 && img.getAttribute("src") && mark(img));
    dom.addEventListener("error", broken, true); // error events do not bubble
    sweep();
    const late = setTimeout(sweep, 800);
    return () => {
      clearTimeout(late);
      dom.removeEventListener("error", broken, true);
    };
  }, [editor]);

  /** Put the stored note into the editor (it changed elsewhere, or a version was restored). */
  const loadInto = useCallback(
    (n: Pick<Note, "title" | "body">) => {
      if (!editor) return;
      layoutRef.current = detectLayout(n.body);
      const sp = splitFrontMatter(editorText(n.body));
      frontRef.current = sp.front;
      tailRef.current = sp.tail;
      setFront(sp.front);
      const { from } = editor.state.selection;
      // not an undo step: Ctrl+Z must never take back what another tab, a rename or an import wrote
      editor.chain().setMeta("addToHistory", false).setContent(guardMarkdown(sp.text), false).run();
      if (editor.isFocused) editor.commands.setTextSelection(Math.min(from, Math.max(1, editor.state.doc.content.size - 1)));
      if (titleDraft.current === null) setTitle(n.title === "Untitled" ? "" : n.title);
      lossy.current = false;
    },
    [editor],
  );

  // The note changed on the server (another tab or pane, a link rename): follow it when there is nothing unsaved here.
  useEffect(() => {
    if (!note || !editor || note.sealed) return;
    if (saver.revision === null) return void saver.setRev(note.rev, note.body);
    // only a NEWER revision is news: a slow refetch that answers after our own save carries the older text
    if (followServer(note.rev, saver, titleDraft.current !== null)) {
      // Never replace the text of a raw block's source field while the cursor is in it: the field is the person's open editor.
      // The newer text waits until they leave it; if they type meanwhile their save is refused as a conflict, never an overwrite.
      const active = document.activeElement;
      if (active instanceof HTMLTextAreaElement && editor.view.dom.contains(active)) {
        active.addEventListener("blur", () => setLeftSource((t) => t + 1), { once: true });
        return;
      }
      saver.setRev(note.rev, note.body);
      loadInto(note);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [note?.rev, editor, saver, state, leftSource]);

  // Leaving this note (or the page): commit the title, save what is pending, keep going in the background until it is stored.
  useEffect(
    () => () => {
      const started = freshNotes.get(noteId);
      void commitRef.current({ confirmDup: false });
      void saver.flush();
      const rescue = (unsaved: Changes, why: "conflict" | "deleted") => {
        const was = qc.getQueryData<Note>(keys.note(noteId))?.title ?? "Note";
        return createNoteCopy(noteId, { title: unsaved.title ?? was, copy_label: "unsaved copy", body: unsaved.body ?? "", client_key: copyKey(`rescue:${noteId}`, unsaved.title ?? was, unsaved.body ?? "") }).then(() => {
          void qc.invalidateQueries({ queryKey: ["notes"] });
          toast.warning(`“${was}” was ${why === "deleted" ? "deleted" : "changed"} elsewhere; your latest text was kept as a new note`, { duration: 10_000 });
        });
      };
      adopt(saver, rescue);
      const n = qc.getQueryData<Note>(keys.note(noteId));
      if (started && Date.now() - started > 1000 && n && n.title === "Untitled" && !n.body.trim() && !n.tags.length && !n.starred && !n.locked && saver.idle && titleDraft.current === null) {
        freshNotes.delete(noteId);
        // "if empty" is checked by the server too: another tab may have written into this note meanwhile
        void api
          .deleteNote(noteId, true)
          .then(() => api.note(noteId).then(() => undefined, () => toast("Empty note discarded")))
          .then(() => qc.invalidateQueries({ queryKey: ["notes"] }));
      }
    },
    [noteId, qc, saver],
  );

  // keep [[link]] colours (existing vs. not created yet) and clicks in sync with the note list
  useEffect(() => {
    if (!editor) return;
    const st = (editor.storage as unknown as { wikiLink: WikiLinkStorage }).wikiLink;
    st.onOpen = (title, _heading, besideClick) => {
      flushRef.current();
      const p = paneRef.current;
      void openRef.current(title, besideClick && p.onOpenBeside ? p.onOpenBeside : p.onOpenHere); // Ctrl/Cmd+click opens beside
    };
    // Re-colour links only when the set of titles really changed: the list refreshes
    // after every autosave, and an extra transaction mid-typing can drop keystrokes.
    const known = new Set(titles.map((t) => titleKey(t.title)));
    const same = known.size === st.known.size && [...known].every((k) => st.known.has(k));
    if (same) return;
    st.known = known;
    if (!(editor.view as unknown as { composing?: boolean }).composing) refreshWikiLinks(editor as never);
  }, [editor, titles]);

  const matches = suggest
    ? titles
        .filter((t) => t.id !== noteId && t.title.toLowerCase().includes(suggest.query.toLowerCase()))
        .slice(0, 8)
    : [];
  const pick = (title: string) => {
    if (!editor || !suggest) return;
    editor.chain().focus().insertContentAt({ from: suggest.from, to: suggest.to }, `${title}]]`).run();
    setSuggest(null);
  };
  useEffect(() => {
    if (!editor || !suggest) return;
    const options = [...matches.map((m) => m.title), ...(suggest.query.trim() && !matches.some((m) => titleKey(m.title) === titleKey(suggest.query)) ? [suggest.query.trim()] : [])];
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") return setSuggest(null);
      if (!options.length) return;
      if (e.key === "ArrowDown" || e.key === "ArrowUp") {
        e.preventDefault();
        e.stopPropagation();
        setSuggest({ ...suggest, index: (suggest.index + (e.key === "ArrowDown" ? 1 : options.length - 1)) % options.length });
      } else if (e.key === "Enter" || e.key === "Tab") {
        e.preventDefault();
        e.stopPropagation();
        pick(options[Math.min(suggest.index, options.length - 1)]!);
      }
    };
    const dom = editor.view.dom;
    dom.addEventListener("keydown", onKey, true);
    return () => dom.removeEventListener("keydown", onKey, true);
  });

  const slashItems = slash ? filterSlash(slash.query) : [];
  const runSlash = (cmd: SlashCommand) => {
    if (!editor || !slash) return;
    editor.chain().focus().deleteRange({ from: slash.from, to: slash.to }).run();
    setSlash(null);
    cmd.run(editor);
  };
  useEffect(() => {
    if (!editor || !slash || !slashItems.length) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        return setSlash(null);
      }
      if (e.key === "ArrowDown" || e.key === "ArrowUp") {
        e.preventDefault();
        e.stopPropagation();
        setSlash({ ...slash, index: (slash.index + (e.key === "ArrowDown" ? 1 : slashItems.length - 1)) % slashItems.length });
      } else if (e.key === "Enter" || e.key === "Tab") {
        e.preventDefault();
        e.stopPropagation();
        runSlash(slashItems[Math.min(slash.index, slashItems.length - 1)]!);
      }
    };
    const dom = editor.view.dom;
    dom.addEventListener("keydown", onKey, true);
    return () => dom.removeEventListener("keydown", onKey, true);
  });

  // the title field grows with its text (long titles wrap instead of being clipped)
  useEffect(() => {
    const el = titleInput.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = `${el.scrollHeight}px`;
  }, [title, note?.id]);
  useEffect(() => {
    if (note && title === null) setTitle(note.title === "Untitled" ? "" : note.title);
  }, [note, title]);
  useEffect(() => {
    if (note && focusTitleFor === noteId && titleInput.current) {
      focusTitleFor = null;
      titleInput.current.focus();
    }
  }, [note, noteId, title]);

  /** Save a version now: what is typed is stored first, then the editing window is closed, so the text so far is its own version. */
  const saveVersion = useCallback(
    async (reason = "saved") => {
      await commitRef.current();
      return saver.snapshot(reason);
    },
    [saver],
  );

  // A raw block is about to be deleted or converted: what is typed is stored and kept as a version first (History: "before raw delete").
  useEffect(() => {
    if (!editor) return;
    const dom = editor.view.dom;
    const on = (e: Event) => {
      const d = (e as CustomEvent<RawChangeDetail>).detail;
      d.handled = true;
      void (async () => {
        const kept = await saver.snapshot(d.reason).catch(() => false);
        if (!kept) saver.armSnapshot(d.reason); // offline or conflicted: the next save that goes through keeps the text before it
        d.proceed();
      })();
    };
    dom.addEventListener(RAW_CHANGE_EVENT, on);
    return () => dom.removeEventListener(RAW_CHANGE_EVENT, on);
  }, [editor, saver]);

  // ⌘S saves a version.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "s") {
        // with two notes open, only the pane that has focus saves a version (nothing focused: the main pane)
        const owner = (document.activeElement as HTMLElement | null)?.closest("[data-note-id]");
        if (owner ? owner.getAttribute("data-note-id") !== noteId : paneRef.current.beside) return;
        e.preventDefault();
        void saveVersion().then((ok) => (ok ? toast.success("Version saved") : toast.error("Couldn’t save a version — your text is kept and will be retried")));
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [saveVersion, noteId]);

  // The three ways out of a conflict (and "Save as new note") each take a moment on the network. The person may keep
  // typing meanwhile, so none of them throws text away at the click: what the editor holds is read again when the
  // answer is in, copied or kept, and only text that was already copied is replaced.
  const [resolving, setResolving] = useState<null | "copy" | "theirs" | "new" | "delete">(null);
  const working = useRef(false);
  const exclusive = async (what: "copy" | "theirs" | "new" | "delete", run: () => Promise<void>) => {
    if (working.current) return; // a second click while it runs would make a second copy
    working.current = true;
    setResolving(what);
    try {
      await run();
    } finally {
      working.current = false;
      setResolving(null);
    }
  };
  /** Everything the editor holds now that is not (all) in the stored note: text, and a title, kind or tags changed here. */
  const mineNow = () => ({
    body: editor ? bodyOf(editor) : "",
    title: (titleDraft.current?.trim() || saver.unsaved.title || note?.title || "Untitled").replace(/\s+/g, " "),
    kind: saver.unsaved.kind ?? note?.kind ?? "general",
    tags: saver.unsaved.tags ?? note?.tags ?? [],
  });
  const sameMine = (a: ReturnType<typeof mineNow>, b: ReturnType<typeof mineNow>) => a.body === b.body && a.title === b.title && a.kind === b.kind && a.tags.join("\u0001") === b.tags.join("\u0001");
  /** The stored note replaces what is in the editor; whatever was pending is dropped (the caller has just checked that nothing newer exists). */
  const showStored = (n: Note) => {
    saver.discard();
    titleDraft.current = null;
    saver.setRev(n.rev, n.body);
    qc.setQueryData(keys.note(noteId), n);
    loadInto(n);
  };
  const failure = (e: unknown) => toast.error(describeSaveError(e).message);

  const takeTheirs = () =>
    exclusive("theirs", async () => {
      try {
        const asked = mineNow();
        const n = await api.note(noteId);
        if (!sameMine(asked, mineNow())) {
          // typed since the click: that text is not "my old edits" to drop, so nothing is dropped
          toast.warning("You kept typing, so nothing was dropped", { description: "Your text is still here. Choose again when you are done." });
          return;
        }
        showStored(n);
      } catch (e) {
        failure(e);
      }
    });
  /** Make a note of what is typed here and keep it up to date with anything typed while that goes on; resolves when the copy holds exactly what the editor holds (nothing awaited after the check). */
  const copyUntilSettled = async (title: string, then: (copy: Note, stored: Note | null) => void, fetchStored: boolean, copyLabel?: string) => {
    let sent = mineNow();
    let copy = await createNoteCopy(noteId, { title, body: sent.body, kind: sent.kind as NoteKind, tags: sent.tags, ...(copyLabel ? { copy_label: copyLabel, client_key: copyKey(`copy:${noteId}`, title, sent.body) } : {}) }, { ask: true }); // the server numbers a copy's title, so two copies never share one
    void qc.invalidateQueries({ queryKey: ["notes"] });
    for (let round = 0; round < 25; round++) {
      const stored = fetchStored ? await api.note(noteId) : null;
      const now = mineNow();
      if (sameMine(sent, now)) return then(copy, stored);
      copy = await api.updateNote(copy.id, { body: now.body, kind: now.kind as NoteKind, tags: now.tags, base_rev: copy.rev });
      sent = now;
    }
    throw new Error("You are still typing — your text is in the copy; try again when you stop.");
  };
  /** "Save my text as a new note": the note is gone, so what was typed becomes a note of its own. */
  const saveAsNew = () =>
    exclusive("new", async () => {
      if (!editor) return;
      try {
        await copyUntilSettled(mineNow().title, (copy) => {
          saver.discard();
          titleDraft.current = null;
          for (const k of ["notes", "note-titles", "note-graph"]) void qc.invalidateQueries({ queryKey: [k] });
          toast.success(`Your text is kept as “${copy.title}”`);
          ui.navigate("notes", copy.id);
        }, false);
      } catch (e) {
        failure(e);
      }
    });
  /** "Restore": the note comes back from the trash under the same id; what was typed is saved on top of it. */
  const restoreDeleted = async () => {
    try {
      const back = await api.restoreDeletedNote(noteId);
      saver.setRev(back.rev, back.body);
      qc.setQueryData(keys.note(noteId), back);
      for (const k of ["notes", "note-titles", "note-graph", "note-connections"]) void qc.invalidateQueries({ queryKey: [k] });
      await saver.resume(back.rev);
      toast.success(`Restored “${back.title}”`);
      editor?.commands.focus(); // the Restore button is gone: keep typing where you were
    } catch (e) {
      toast.error((e as Error).message);
    }
  };
  const [theirs, setTheirs] = useState<string | null>(null);
  const compare = async () => {
    try {
      setTheirs(theirs === null ? (await api.note(noteId)).body : null);
    } catch (e) {
      toast.error((e as Error).message);
    }
  };
  const keepCopy = () =>
    exclusive("copy", async () => {
      if (!editor) return;
      try {
        await copyUntilSettled(
          mineNow().title,
          (copy, stored) => {
            if (stored) showStored(stored);
            toast.success(`Your text is kept as “${copy.title}”`);
          },
          true,
          "my copy",
        );
      } catch (e) {
        failure(e);
      }
    });
  /** Delete: the last typed text is stored first, so the trashed note (and Undo) holds it. */
  const remove = () =>
    exclusive("delete", async () => {
      if (!note) return;
      try {
        await commitRef.current({ confirmDup: false });
        if (!(await saver.flush()) && editor) {
          // offline, refused or in conflict: the latest text could not be stored, so it is kept as a note of its own
          await createNoteCopy(noteId, { title: note.title, copy_label: "unsaved copy", body: bodyOf(editor), kind: note.kind }, { ask: true });
          void qc.invalidateQueries({ queryKey: ["notes"] });
          toast.warning("Your latest text could not be saved first, so it was kept as a new note");
        }
        await api.deleteNote(noteId);
      } catch (e) {
        return void toast.error(describeSaveError(e).message);
      }
      const late = saver.unsaved; // typed while the delete ran: goes back into the note if it is brought back
      saver.discard();
      titleDraft.current = null;
      for (const k of ["notes", "note-titles", "note-graph", "note-connections"]) void qc.invalidateQueries({ queryKey: [k] });
      toast(`Deleted “${note.title}”`, {
        duration: 12_000,
        action: {
          label: "Undo",
          onClick: () =>
            void api
              .restoreDeletedNote(noteId)
              .then(async (back) => {
                if (late.body !== undefined && late.body.trimEnd() !== back.body.trimEnd()) await api.updateNote(back.id, { ...(late as Partial<Note>), base_rev: back.rev });
                for (const k of ["notes", "note-titles", "note-graph", "note-connections", "note"]) void qc.invalidateQueries({ queryKey: [k] });
                ui.navigate("notes", back.id);
              })
              .catch((e: Error) => toast.error(e.message)),
        },
      });
      if (pane.onDeleted) pane.onDeleted();
      else ui.navigate("notes");
    });

  if (!note) return <div className="doc faint">Loading…</div>;
  const M = KIND_META[note.kind];
  const shownState: SaveState = state === "saved" && titleDraft.current !== null ? "dirty" : state;
  const warnKept = shownState === "saved" && keepFailing; // text typed earlier is not stored anywhere but this browser: never say "Saved" then

  return (
    <>
      <div className="editor-top">
        <div className="crumbs">
          <M.icon /> {M.label}
          {note.note_date && <span>· {note.note_date}</span>}
        </div>
        {editor && <FormatBar editor={editor} />}
        {editor && <NoteAssist editor={editor} enabled={!!aiStatus?.enabled} saveVersion={saveVersion} />}
        <span className="editor-actions">
          <span className="save-indicator" aria-live="polite">
            <span className="dot" style={{ background: warnKept ? "var(--red)" : shownState === "saved" ? "var(--green)" : shownState === "error" || shownState === "conflict" || shownState === "deleted" ? "var(--red)" : "var(--orange)" }} />
            {warnKept ? "Not all saved — earlier text is waiting" : shownState === "saved" ? `Saved · v${note.version}` : shownState === "saving" ? "Saving…" : shownState === "dirty" ? "Editing" : shownState === "conflict" ? "Not saved — changed elsewhere" : shownState === "deleted" ? "Not saved — deleted elsewhere" : "Not saved — retrying"}
            {shownState === "error" && (
              <button className="btn sm" onClick={() => void saver.retryNow()}>
                Retry
              </button>
            )}
          </span>
          <button
            className="btn icon sm ghost"
            aria-label={note.starred ? "Unstar note" : "Star note"}
            aria-pressed={!!note.starred}
            title={note.starred ? "Starred: kept at the top of the list" : "Star: keep at the top of the list"}
            onClick={async () => {
              try {
                const n = await api.starNote(noteId, !note.starred);
                qc.setQueryData<Note>(keys.note(noteId), (old) => (old ? { ...old, starred: n.starred } : old));
                void qc.invalidateQueries({ queryKey: ["notes"] });
              } catch (e) {
                toast.error((e as Error).message);
              }
            }}
          >
            <Star className={note.starred ? "starred" : undefined} />
          </button>
          {pane.onOpenBeside && <BesidePicker currentId={noteId} onPick={pane.onOpenBeside} />}
          <button className="btn sm ghost" onClick={() => setHistoryOpen(true)} title="Version history">
            <History /> History
          </button>
          <button
            className="btn sm ghost"
            title={note.locked ? "Store this note unencrypted again" : "Encrypt this note with your lock password; it is left out of search, the AI and exports"}
            onClick={async () => {
              await commitRef.current();
              if (!(await saver.flush())) return void toast.error("Your latest edits aren’t saved yet — try again in a moment.");
              if (!(await ensureUnlocked())) return;
              locking.current = !note.locked;
              if (!note.locked && !((await readableCopiesGone(noteId, () => recoverRef.current())) && (await saver.flush()))) {
                locking.current = false;
                const kept = peekOutboxes(noteId).map((e) => ({ key: e.key, body: e.entry.pending.body }));
                // nothing readable may be left behind a lock: show what is in the way, and how to drop it
                return void toast.error("Not locked: text typed earlier is still kept readable in this browser", {
                  description: `Close other windows with this note, or wait until it is saved. You can also discard that copy${firstLines(kept) ? `, which begins ${firstLines(kept)}` : ""}.`,
                  duration: 20_000,
                  action: { label: "Discard copy", onClick: () => discardSeen(kept) },
                });
              }
              try {
                const n = note.locked ? await api.removeNoteLock(noteId) : await api.lockNote(noteId);
                setSecretNote(noteId, !!n.locked);
                qc.setQueryData(keys.note(noteId), n);
                saver.setRev(n.rev, n.body);
                for (const k of ["notes", "note-connections", "note-graph"]) void qc.invalidateQueries({ queryKey: [k] });
                toast.success(n.locked ? "Note locked" : "Lock removed", { description: n.locked ? "Encrypted. It opens with your password, and locks again when idle." : undefined });
              } catch (e) {
                toast.error((e as Error).message);
              } finally {
                locking.current = false;
              }
            }}
          >
            {note.locked ? <LockOpen /> : <Lock />} {note.locked ? "Remove lock" : "Lock"}
          </button>
          <button className="btn icon sm ghost danger" aria-label="Delete note" disabled={resolving !== null} onClick={() => void remove()}>
            <Trash2 />
          </button>
        </span>
      </div>
      {state === "conflict" && (
        <div className="note-banner conflict" role="alert">
          <span className="grow">
            <strong>This note changed somewhere else</strong> (another tab or pane, or a link rename), and your latest edits are not saved yet. Nothing has been overwritten.
          </span>
          <button className="btn sm primary" disabled={resolving !== null} onClick={() => void keepCopy()}>
            {resolving === "copy" ? "Making a copy…" : "Keep mine as a copy"}
          </button>
          <button className="btn sm" aria-pressed={theirs !== null} onClick={() => void compare()}>
            {theirs === null ? "Compare" : "Hide comparison"}
          </button>
          <button className="btn sm" disabled={resolving !== null} onClick={() => void takeTheirs()}>
            Load the new version (drop my edits)
          </button>
          <button className="btn sm" disabled={resolving !== null} onClick={() => void saver.overwriteWithMine()}>
            Overwrite with mine
          </button>
          {theirs !== null && editor && (
            <pre className="version-diff note-compare" aria-label="What is stored now compared with your text">
              {wordDiff(theirs, bodyOf(editor)).map((p, i) => (
                <span key={i} className={p.kind === "add" ? "diff-add" : p.kind === "del" ? "diff-del" : undefined}>
                  {p.text}
                </span>
              ))}
            </pre>
          )}
        </div>
      )}
      {state === "deleted" && (
        <div className="note-banner error" role="alert">
          <span className="grow">
            <strong>This note was deleted elsewhere.</strong> Your text is still here and nothing is retried until you choose.
          </span>
          <button className="btn sm primary" disabled={resolving !== null} onClick={() => void saveAsNew()}>
            {resolving === "new" ? "Saving…" : "Save as new note"}
          </button>
          <button className="btn sm" disabled={resolving !== null} onClick={() => void restoreDeleted()}>
            Restore
          </button>
        </div>
      )}
      {warnKept && (
        <div className="note-banner error" role="alert">
          <span className="grow">
            <strong>Text you typed earlier is not saved on the server yet.</strong> It is kept in this browser and the copy is being retried.
          </span>
          <button className="btn sm primary" onClick={() => retryKeeping(noteId)}>
            Retry now
          </button>
        </div>
      )}
      {state === "error" && (
        <div className="note-banner error" role="alert">
          <span className="grow">
            <strong>Not saved.</strong> {saveMessage}
          </span>
          <button className="btn sm primary" onClick={() => void saver.retryNow()}>
            Retry now
          </button>
        </div>
      )}
      <motion.article className="doc" initial={{ opacity: 0, y: 6 }} animate={{ opacity: 1, y: 0 }} transition={{ duration: 0.2 }}>
        <textarea
          ref={titleInput}
          className="doc-title"
          rows={1}
          value={title ?? ""}
          placeholder="Untitled"
          aria-label="Title"
          onChange={(e) => {
            setTitle(e.target.value.replace(/\n/g, " "));
            titleDraft.current = e.target.value.replace(/\n/g, " ");
          }}
          onBlur={() => void commitTitle()}
          onKeyDown={(e) => {
            if (e.key === "Enter") {
              e.preventDefault();
              void commitTitle();
              // synchronously: tiptap's own focus() waits a frame, and fast typing after Enter landed in the title
              if (editor) {
                editor.view.dispatch(editor.state.tr.setSelection(Selection.atStart(editor.state.doc)));
                editor.view.focus();
              }
            }
          }}
        />
        <div className="doc-props">
          <select className="prop-select" value={note.kind} aria-label="Kind" onChange={(e) => void saver.commit({ kind: e.target.value })}>
            {(Object.keys(KIND_META) as NoteKind[]).map((k) => (
              <option key={k} value={k}>
                {KIND_META[k].label}
              </option>
            ))}
          </select>
          <NoteTagEditor tags={note.tags} inline={note.inline_tags ?? []} onChange={(tags) => void saver.commit({ tags })} />
          <span className="faint" style={{ fontSize: "0.8571rem" }}>
            Edited {relativeTime(note.updated_at)}
          </span>
        </div>
        {front && (
          <details className="note-frontmatter">
            <summary>Properties ({front.trim().split("\n").length - 2} lines of front matter, kept as written)</summary>
            <pre>{front}</pre>
          </details>
        )}
        <EditorContent editor={editor} />
        {suggest && (
          <div className="wiki-suggest" role="listbox" aria-label="Link to a note" style={{ left: suggest.left, top: suggest.top }}>
            {matches.map((t, i) => (
              <button key={t.id} role="option" aria-selected={i === suggest.index} className={cx(i === suggest.index && "on")} onMouseDown={(e) => { e.preventDefault(); pick(t.title); }}>
                {t.title}
              </button>
            ))}
            {suggest.query.trim() && !matches.some((m) => titleKey(m.title) === titleKey(suggest.query)) && (
              <button role="option" aria-selected={suggest.index === matches.length} className={cx("new", suggest.index === matches.length && "on")} onMouseDown={(e) => { e.preventDefault(); pick(suggest.query.trim()); }}>
                + Link to new note “{suggest.query.trim()}”
              </button>
            )}
            {!suggest.query.trim() && matches.length === 0 && <div className="faint">Type a note title…</div>}
          </div>
        )}
        {slash && slashItems.length > 0 && (
          <div className="wiki-suggest slash-menu" role="listbox" aria-label="Insert" style={{ left: slash.left, top: slash.top }}>
            {slashItems.map((c, i) => (
              <button key={c.id} role="option" aria-selected={i === slash.index} className={cx(i === slash.index && "on")} onMouseDown={(e) => { e.preventDefault(); runSlash(c); }}>
                <c.icon size={15} />
                <span>{c.label}</span>
                <span className="faint">{c.hint}</span>
              </button>
            ))}
          </div>
        )}
        <NoteEmbeds
          editor={editor}
          selfId={note.id}
          onOpen={(id, t) => {
            flushRef.current();
            if (id) goHere(id);
            else void openByTitle(t, pane.onOpenHere);
          }}
        />
        <BoardEmbeds body={note.body} />
        <NoteConnections
          noteId={note.id}
          onOpenNote={(id) => {
            flushRef.current();
            goHere(id);
          }}
          onOpenTitle={(t) => void openByTitle(t, pane.onOpenHere)}
          onJumpHeading={(i) => editor?.view.dom.querySelectorAll("h1, h2, h3, h4, h5, h6")[i]?.scrollIntoView({ behavior: "smooth", block: "center" })}
        />
      </motion.article>
      <HistorySheet
        open={historyOpen}
        note={note}
        restoring={restoring}
        onClose={() => setHistoryOpen(false)}
        beforeRestore={async () => {
          // what is typed must be stored first, or the late autosave would overwrite the restored text
          await commitRef.current();
          if (!(await saver.flush()) || !(await saver.snapshot("before restore"))) {
            toast.error("Your latest edits couldn’t be saved first, so nothing was restored. Try again in a moment.");
            return false;
          }
          editor?.setEditable(false);
          setRestoring(true);
          return true;
        }}
        onRestored={(n) => {
          // the server is the truth now: drop anything still pending and show what was stored
          saver.discard();
          saver.setRev(n.rev, n.body);
          titleDraft.current = null;
          setTitle(n.title === "Untitled" ? "" : n.title);
          loadInto(n);
        }}
        onRestoreEnd={() => {
          editor?.setEditable(true);
          setRestoring(false);
        }}
      />
    </>
  );
}

function FormatBar({ editor }: { editor: Editor }) {
  const [, force] = useState(0);
  useEffect(() => {
    const f = () => force((x) => x + 1);
    editor.on("transaction", f);
    editor.on("focus", f);
    editor.on("blur", f);
    return () => {
      editor.off("transaction", f);
      editor.off("focus", f);
      editor.off("blur", f);
    };
  }, [editor]);
  const b = (label: string, icon: LucideIcon, active: boolean, run: () => void) => {
    const I = icon;
    return (
      <button key={label} className={cx(active && editor.isFocused && "on")} aria-label={label} aria-pressed={active && editor.isFocused} title={label} onMouseDown={(e) => e.preventDefault()} onClick={run}>
        <I />
      </button>
    );
  };
  const c = () => editor.chain().focus();
  return (
    <div className={cx("format-bar", !editor.isFocused && "blurred")} role="toolbar" aria-label="Formatting">
      {b("Heading 1", Heading1, editor.isActive("heading", { level: 1 }), () => c().toggleHeading({ level: 1 }).run())}
      {b("Heading 2", Heading2, editor.isActive("heading", { level: 2 }), () => c().toggleHeading({ level: 2 }).run())}
      {b("Bold", Bold, editor.isActive("bold"), () => c().toggleBold().run())}
      {b("Italic", Italic, editor.isActive("italic"), () => c().toggleItalic().run())}
      {b("Bulleted list", List, editor.isActive("bulletList"), () => c().toggleBulletList().run())}
      {b("Numbered list", ListOrdered, editor.isActive("orderedList"), () => c().toggleOrderedList().run())}
      {b("Checklist", ListChecks, editor.isActive("taskList"), () => c().toggleTaskList().run())}
      {b("Quote", Quote, editor.isActive("blockquote"), () => c().toggleBlockquote().run())}
      {b("Code block", Code, editor.isActive("codeBlock"), () => c().toggleCodeBlock().run())}
    </div>
  );
}

const unescapeMd = (t: string) => t.replace(/\\([\\`*_{}[\]()#+\-.!|<>~$])/g, "$1");

/** What History says about why a version was kept. */
const REASONS: Record<string, string> = {
  autosave: "autosave",
  saved: "saved (⌘S)",
  created: "created",
  "before improve": "before improve",
  improved: "AI improvement",
  "before restore": "before restore",
  restored: "restored",
  "before raw delete": "before raw delete",
  "before raw convert": "before convert",
  "before rewrite": "original, before first edit",
  "link rename": "link rename",
  "linked a mention": "linked a mention",
  imported: "imported",
};
const reasonLabel = (r?: string) => (r ? (REASONS[r] ?? r) : "");

function HistorySheet({
  open,
  note,
  restoring,
  onClose,
  onRestored,
  beforeRestore,
  onRestoreEnd,
}: {
  open: boolean;
  note: Note;
  restoring: boolean;
  onClose: () => void;
  onRestored: (n: Note) => void;
  /** Store everything typed first; false = do not restore. */
  beforeRestore: () => Promise<boolean>;
  onRestoreEnd: () => void;
}) {
  const qc = useQueryClient();
  const { data: allVersions = [] } = useQuery({ queryKey: keys.versions(note.id), queryFn: () => api.versions(note.id), enabled: open });
  // ⌘S inside an editing window keeps the same text under a second number: one row for both ("also kept as version 3"), the newest label wins
  const alsoAs = new Map<number, number[]>();
  let lastShown: NoteVersion | undefined;
  const versions = allVersions.filter((v) => {
    if (lastShown && lastShown.body === v.body && lastShown.title === v.title) {
      alsoAs.set(lastShown.version, [...(alsoAs.get(lastShown.version) ?? []), v.version]);
      return false;
    }
    lastShown = v;
    return true;
  });
  const [selected, setSelected] = useState<NoteVersion | null>(null);
  const [changes, setChanges] = useState(false);
  const current = selected ?? versions[0];
  const isLatest = !!current && current.version === note.version;

  return (
    <Sheet open={open} onClose={onClose} label="Version history">
      <div className="sheet-head">
        <History size={16} />
        <strong style={{ fontWeight: 600 }}>Version history</strong>
        <span className="faint" style={{ fontSize: "0.8571rem" }}>
          {versions.length} versions · restoring never deletes history
        </span>
        <button className="btn icon ghost" style={{ marginLeft: "auto" }} aria-label="Close" onClick={onClose}>
          <X />
        </button>
      </div>
      <div style={{ display: "grid", gridTemplateColumns: "180px 1fr", minHeight: 0, flex: 1 }}>
        <div style={{ borderRight: "1px solid var(--border)", overflowY: "auto", padding: 8 }}>
          {versions.map((v) => (
            <button key={v.version} className={cx("note-item", current?.version === v.version && "active")} onClick={() => setSelected(v)}>
              <span className="n-title">
                Version {v.version}
                {v.version === note.version && <span className="chip n-current">current</span>}
              </span>
              <span className="n-meta">
                {relativeTime(v.created_at)}
                {reasonLabel(v.reason) && ` · ${reasonLabel(v.reason)}`}
                {alsoAs.has(v.version) && ` · same text as v${alsoAs.get(v.version)!.join(", v")}`}
              </span>
            </button>
          ))}
        </div>
        <div style={{ overflowY: "auto", padding: "16px 20px" }}>
          {current && (
            <>
              <h3 style={{ fontSize: "1.2857rem", fontWeight: 650 }}>{current.title}</h3>
              <div className="faint" style={{ fontSize: "0.8571rem", margin: "4px 0 14px" }}>
                {new Date(current.created_at).toLocaleString()}
                {!isLatest && (
                  <button className="btn sm ghost" style={{ marginLeft: 8 }} aria-pressed={changes} onClick={() => setChanges(!changes)}>
                    {changes ? "Show the text" : "Show changes since then"}
                  </button>
                )}
              </div>
              {changes && !isLatest ? (
                <pre className="version-diff" aria-label="Changes between this version and the current note">
                  {wordDiff(unescapeMd(current.body), unescapeMd(note.body)).map((p, i) => (
                    <span key={i} className={p.kind === "add" ? "diff-add" : p.kind === "del" ? "diff-del" : undefined}>
                      {p.text}
                    </span>
                  ))}
                </pre>
              ) : (
                <pre className="version-diff">{unescapeMd(current.body) || "(empty)"}</pre>
              )}
              {!isLatest && (
                <button
                  className="btn primary"
                  disabled={restoring}
                  onClick={async () => {
                    try {
                      if (!(await beforeRestore())) return;
                      const n = await api.restoreVersion(note.id, current.version);
                      qc.setQueryData(keys.note(note.id), n);
                      void qc.invalidateQueries({ queryKey: keys.versions(note.id) });
                      void qc.invalidateQueries({ queryKey: ["notes"] });
                      onRestored(n);
                      toast.success(`Restored version ${current.version} as version ${n.version}`);
                      setSelected(null);
                      onClose();
                    } catch (e) {
                      toast.error(`Couldn’t restore: ${(e as Error).message}`);
                    } finally {
                      onRestoreEnd();
                    }
                  }}
                >
                  <History /> Restore as new version
                </button>
              )}
            </>
          )}
        </div>
      </div>
    </Sheet>
  );
}

/** New note from a template (notes of kind “Template”; {{date}}, {{time}}, {{weekday}}, {{title}} are filled in). */
function TemplateMenu() {
  const ui = useUi();
  const qc = useQueryClient();
  const [open, setOpen] = useState(false);
  const { data: templates = [] } = useNotes("template");
  return (
    <span style={{ position: "relative" }}>
      <button className="btn sm ghost" aria-expanded={open} aria-label="New note from a template" title="New note from a template" onClick={() => setOpen((o) => !o)}>
        <LayoutTemplate />
      </button>
      {open && (
        <div className="menu-pop" role="menu" aria-label="Templates" onMouseLeave={() => setOpen(false)}>
          {templates.map((t) => (
            <button
              key={t.id}
              role="menuitem"
              onClick={async () => {
                setOpen(false);
                const name = prompt("Title for the new note", `${t.title.replace(/\s*template$/i, "")} ${new Date().toISOString().slice(0, 10)}`.trim());
                if (name === null) return;
                const n = await api.noteFromTemplate(t.id, name);
                void qc.invalidateQueries({ queryKey: ["notes"] });
                ui.navigate("notes", n.id);
              }}
            >
              {t.title}
            </button>
          ))}
          {templates.length === 0 && (
            <div className="faint" style={{ padding: "6px 8px", fontSize: "0.82rem", maxWidth: 230 }}>
              No templates yet. Set a note’s kind to <b>Template</b>; use {"{{date}}"}, {"{{weekday}}"}, {"{{title}}"} inside.
            </div>
          )}
        </div>
      )}
    </span>
  );
}

/** Export all notes as an Obsidian-compatible vault, or import one (.zip or .md). */
function VaultMenu() {
  const [open, setOpen] = useState(false);
  const [review, setReview] = useState<{ file: File; report: ImportReport } | null>(null);
  const file = useRef<HTMLInputElement>(null);
  useEffect(() => {
    const go = () => file.current?.click();
    window.addEventListener("ppos-notes-import", go);
    return () => window.removeEventListener("ppos-notes-import", go);
  }, []);
  return (
    <span style={{ position: "relative" }}>
      <button className="btn sm ghost" aria-expanded={open} aria-label="Markdown vault" title="Export or import Markdown (Obsidian vault)" onClick={() => setOpen((o) => !o)}>
        <FolderSync />
      </button>
      <input
        ref={file}
        type="file"
        hidden
        accept=".zip,.md,application/zip,text/markdown"
        aria-label="Import Markdown notes"
        onChange={async (e) => {
          const f = e.target.files?.[0];
          e.target.value = "";
          if (!f) return;
          try {
            setReview({ file: f, report: await api.importNotes(f, { dryRun: true }) }); // read only: nothing is written until the person confirms
          } catch (err) {
            toast.error((err as Error).message);
          }
        }}
      />
      <ImportReview key={review ? `${review.file.name}|${review.file.size}|${review.file.lastModified}` : "none"} file={review?.file ?? null} report={review?.report ?? null} onClose={() => setReview(null)} />
      {open && (
        <div className="menu-pop" role="menu" aria-label="Markdown vault" onMouseLeave={() => setOpen(false)}>
          <button
            role="menuitem"
            onClick={async () => {
              setOpen(false);
              try {
                const r = await apiFetch("/api/notes/export.zip");
                if (!r.ok) throw new Error(`The export failed (${r.status}).`);
                const skipped = Number(r.headers.get("X-Locked-Notes-Skipped") ?? 0);
                const url = URL.createObjectURL(await r.blob());
                const a = document.createElement("a");
                a.href = url;
                a.download = "personal-os-notes.zip";
                a.click();
                setTimeout(() => URL.revokeObjectURL(url), 10_000);
                if (skipped > 0)
                  toast.warning(`${skipped} locked note${skipped === 1 ? " was" : "s were"} left out of the export`, { description: "Locked notes stay encrypted here. Remove their lock first to include them.", duration: 12_000 });
              } catch (err) {
                toast.error((err as Error).message);
              }
            }}
          >
            Export all notes (.zip, opens in Obsidian)
          </button>
          <button role="menuitem" onClick={() => { setOpen(false); file.current?.click(); }}>
            Import a vault (.zip) or .md file…
          </button>
        </div>
      )}
    </span>
  );
}

/** [[board:Title]] in a note: a live, clickable preview of that board under the text. */
function BoardEmbeds({ body }: { body: string }) {
  const ui = useUi();
  const { data: boards = [] } = useQuery({ queryKey: ["boards"], queryFn: api.boards, staleTime: 60_000 });
  const names = [...new Set([...body.replace(/\\([[\]|])/g, "$1").matchAll(/\[\[board:([^\]|#]+)/gi)].map((m) => titleKey(m[1]!)))];
  const found = names.map((n) => boards.find((b) => titleKey(b.title) === n)).filter((b): b is NonNullable<typeof b> => !!b);
  if (!found.length) return null;
  return (
    <section className="board-embeds" aria-label="Boards in this note">
      {found.map((b) => (
        <BoardPreview key={b.id} id={b.id} locked={b.locked} onOpen={() => ui.navigate("boards", b.id)} />
      ))}
    </section>
  );
}

function BoardPreview({ id, onOpen, locked }: { id: string; onOpen: () => void; locked?: boolean }) {
  const { data, isError } = useQuery({ queryKey: ["board", id], queryFn: () => api.board(id), staleTime: 30_000, retry: !locked });
  if (isError && locked)
    return (
      <button className="board-embed" onClick={onOpen}>
        <span className="board-embed-title">
          <Lock size={13} /> Locked board
        </span>
      </button>
    );
  if (!data) return null;
  const src = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(toSvg(data.items, data.refs, data.board.title))}`;
  return (
    <button className="board-embed" onClick={onOpen} title={`Open the board “${data.board.title}”`}>
      <span className="board-embed-title">
        <LayoutDashboard size={13} /> {data.board.title}
        <span className="faint"> · {data.items.length} items</span>
      </span>
      {data.items.length ? <img src={src} alt={`Preview of the board ${data.board.title}`} /> : <span className="faint">Empty board</span>}
    </button>
  );
}
