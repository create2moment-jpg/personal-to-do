import { openTidy } from "../../lib/noteTidy";
import { useQueryClient } from "@tanstack/react-query";
import { Archive, ArrowUpDown, CheckSquare, ChevronLeft, FolderInput, FolderPlus, PanelLeft, Plus, Search, Star, X, Inbox, List, Table2 } from "lucide-react";
import { type ReactNode, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { toast } from "sonner";
import { errorText } from "../../lib/errors";
import { DEEPEST, levelsLeft } from "../../lib/noteTree";
import { filterParams, goneFrom, homeName, homesApi, newNotePlace, type NoteFilter, type NoteSort, type NoteView, placeFilter, type PlaceId, placeTitle, SORTS, withQuick } from "../../lib/noteHomes";
import { useSettled } from "../../lib/noteList";
import { keys, usePeople } from "../../lib/queries";
import type { Note, NoteKind, NoteSummary } from "../../lib/types";
import { useUi } from "../../lib/ui-store";
import { cx } from "../../lib/util";
import { NEEDS_A_WORD, onlyLeftOut, SEARCH_TIP } from "../../lib/searchSyntax";
import { onShowTag } from "../NoteTags";
import { FolderList, FolderTrail } from "./FolderView";
import { NewFolderDialog } from "./NewFolderDialog";
import { FilterSimilar, FilterSuggestions } from "./FilterHelp";
import { HomesRail } from "./HomesRail";
import { KIND_META } from "./kinds";
import { MoveDialog, useHomes } from "./MoveDialog";
import { archiveProjectNotes, moveNotes, onAskToMoveNote } from "./moves";
import { allIds, NotesList } from "./NotesList";
import { NoteTable, useTableSettings } from "./NoteTable";
import { ViewDialog } from "./ViewDialog";

/** A choice remembered in this browser only (which place, sorting, the left column). */
function useKept(key: string, initial: string): [string, (v: string) => void] {
  const [value, setValue] = useState(() => {
    try {
      return localStorage.getItem(key) ?? initial;
    } catch {
      return initial;
    }
  });
  const set = useCallback(
    (v: string) => {
      setValue(v);
      try {
        localStorage.setItem(key, v);
      } catch {
        /* storage can be blocked: it just is not remembered */
      }
    },
    [key],
  );
  return [value, set];
}

function useMedia(query: string): boolean {
  const [hit, setHit] = useState(() => window.matchMedia?.(query).matches ?? false);
  useEffect(() => {
    const m = window.matchMedia?.(query);
    if (!m) return;
    const on = () => setHit(m.matches);
    on();
    m.addEventListener("change", on);
    return () => m.removeEventListener("change", on);
  }, [query]);
  return hit;
}

/** Remember that a note was opened (for "Not opened in 6 months"). It changes nothing in the note itself. */
export function useOpened(id: string | undefined) {
  useEffect(() => {
    if (id) void homesApi.opened(id).catch(() => undefined); // offline or gone: nothing the owner needs to know
  }, [id]);
}

const isId = (id: string | undefined): id is string => !!id && /^[0-9a-f-]{20,}$/i.test(id);

export interface NotesBrowserProps {
  /** The open note (or a page like the graph). */
  activeId?: string;
  /** Two notes are open side by side: the left column makes room earlier. */
  split: boolean;
  onOpen: (n: NoteSummary, e: { ctrlKey: boolean; metaKey: boolean; shiftKey: boolean }) => void;
  onCreate: (start: Partial<Note>) => Promise<boolean>;
  /** Buttons at the foot of the left column (graph, templates, trash, import and export). */
  tools: ReactNode;
  children: ReactNode;
}

/** The Notes page around the editor: places on the left, the list in the middle. It never touches a note's text. */
export function NotesBrowser({ activeId, split, onOpen, onCreate, tools, children }: NotesBrowserProps) {
  const ui = useUi();
  const qc = useQueryClient();
  const { data: homes } = useHomes();
  const { data: people } = usePeople();
  const [place, setPlaceRaw] = useKept("ppos-notes-place", "all");
  const [sortRaw, setSort] = useKept("ppos-notes-sort", "updated");
  const sort: NoteSort = SORTS.some(([id]) => id === sortRaw) ? (sortRaw as NoteSort) : "updated";
  const [kind, setKind] = useState<NoteKind | undefined>();
  const [starred, setStarred] = useState(false);
  const [tag, setTag] = useState<string | undefined>();
  const [text, setText] = useState("");
  const settled = useSettled(text);

  // the left column: shown or hidden on wide screens (remembered), a panel over the list on narrow ones
  const [rail, setRail] = useKept("ppos-notes-rail", "open");
  const narrow = useMedia(split ? "(max-width: 1699px)" : "(max-width: 1199px)");
  const [drawer, setDrawer] = useState(false);
  const railButton = useRef<HTMLButtonElement>(null);
  const shown = narrow ? drawer : rail === "open";
  const closeDrawer = useCallback(() => {
    setDrawer(false);
    railButton.current?.focus();
  }, []);
  useEffect(() => setDrawer(false), [narrow, activeId]);
  const slot = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (drawer) slot.current?.querySelector<HTMLElement>('[aria-current="page"], .rail-place')?.focus(); // the keyboard follows into the panel
  }, [drawer]);

  const setPlace = (id: PlaceId) => {
    setPlaceRaw(id);
    setKind(undefined);
    setStarred(false);
    setTag(undefined);
    setText("");
    if (narrow) closeDrawer();
    // a phone shows the list; so does a table, which an open note covers
    if (activeId && (asTable || window.matchMedia?.("(max-width: 860px)").matches)) ui.navigate("notes");
  };
  const placeNow = useRef(place);
  placeNow.current = place;
  const base = placeFilter(place, homes, people);
  useEffect(() => {
    if (base !== null) return;
    // that project, area, person or view is gone; a moment later, because after a merge the folder it went into is shown instead
    const t = window.setTimeout(() => setPlaceRaw("all"), 150);
    return () => window.clearTimeout(t);
  }, [base, setPlaceRaw]);
  useEffect(
    () =>
      onShowTag((t) => {
        setPlaceRaw("all");
        setKind(undefined);
        setStarred(false);
        setText("");
        setTag(t);
      }),
    [setPlaceRaw],
  );

  const filter = useMemo<NoteFilter>(() => withQuick(base ?? {}, { kind, tag, starred, text: settled }), [JSON.stringify(base), kind, tag, starred, settled]); // eslint-disable-line react-hooks/exhaustive-deps
  const listKey = filterParams(filter);
  const [total, setTotal] = useState<number | null>(null);
  const [table, changeTable] = useTableSettings(place);
  const asTable = table.mode === "table";

  // ---------------------------------------------------------------- choosing several
  const [selected, setSelected] = useState<ReadonlySet<string>>(new Set());
  const [selecting, setSelecting] = useState(false);
  useEffect(() => {
    setSelected(new Set()); // never act on notes that are no longer in the list on screen
    setSelecting(false);
  }, [listKey]);
  const onSelect = useCallback(
    (ids: string[], on: boolean) =>
      setSelected((old) => {
        const next = new Set(old);
        for (const id of ids) if (on) next.add(id); else next.delete(id);
        return next;
      }),
    [],
  );
  const clear = () => {
    setSelected(new Set());
    setSelecting(false);
  };
  const [moving, setMoving] = useState<{ ids: string[]; title?: string } | null>(null);
  const askMove = useCallback((ids: string[], title?: string) => setMoving({ ids, title }), []);
  useEffect(() => onAskToMoveNote(() => isId(activeId) && setMoving({ ids: [activeId], title: qc.getQueryData<Note>(keys.note(activeId))?.title })), [activeId, qc]);
  const move = async (ids: string[], to: Parameters<typeof moveNotes>[1], where: string, title?: string) => {
    if (await moveNotes(ids, to, where, title)) clear();
  };

  const [viewDialog, setViewDialog] = useState<null | { view?: NoteView }>(null);
  const openFolder = place.startsWith("area:") ? homes?.areas.find((a) => `area:${a.id}` === place) : undefined;
  const [newFolder, setNewFolder] = useState<{ parent: string | null } | null>(null);
  const noRoom = !!openFolder && levelsLeft(homes?.areas ?? [], openFolder.id) <= 0;
  const askFolder = () => setNewFolder({ parent: openFolder?.id ?? null });
  const newFolderHint = noRoom ? DEEPEST : openFolder ? `New folder in “${openFolder.name}”` : "New folder";
  const newNoteIn = (areaId: string) => {
    setPlace(`area:${areaId}`);
    return onCreate({ home: "area", area_id: areaId, kind: "general" });
  };
  const create = () => onCreate({ ...newNotePlace(filter), kind: filter.kind ?? "general", tags: filter.tags ?? [] });
  const title = placeTitle(place, homes, people);
  const project = place.startsWith("project:") ? homes?.projects.find((p) => `project:${p.id}` === place) : undefined;
  const ownView = place.startsWith("own:") ? homes?.views.find((v) => `own:${v.id}` === place) : undefined;
  const gone = ownView ? goneFrom(ownView.filter, homes) : null;
  const quick = !!kind || starred || !!tag || !!text;
  const busyFilter = [settled.trim() && `with “${settled.trim()}”`, tag && `tagged #${tag}`, starred && "with a star", kind && `of the kind ${KIND_META[kind].label}`].filter(Boolean).join(", ");

  // under the words of an empty folder
  const newButtons = (
    <div className="notes-new">
      <button className="btn sm" onClick={() => void create()}>
        <Plus /> New note
      </button>
      <button className="btn sm" disabled={noRoom} title={newFolderHint} onClick={askFolder}>
        <FolderPlus /> New folder
      </button>
    </div>
  );
  // the folders inside what is open: the top ones for "Folders" itself
  const subFolders = place === "home:area" || openFolder ? (homes?.areas ?? []).filter((a) => a.parent_id === (openFolder?.id ?? null)) : [];
  const empty = gone ? (
    `This view shows a ${gone} that is gone. Nothing was deleted with the view: choose another place for it, or remove it.`
  ) : busyFilter ? (
    <>
      No notes {busyFilter} {place === "all" ? "" : `in “${title}” `}yet.
      {place !== "all" && settled.trim() && (
        <button
          className="btn sm"
          onClick={() => {
            const words = text;
            setPlace("all");
            setText(words);
          }}
        >
          Search all notes
        </button>
      )}
      {settled.trim() && <span className="faint">{onlyLeftOut(settled) ? NEEDS_A_WORD : SEARCH_TIP}</span>}
    </>
  ) : place === "home:inbox" ? (
    "The Inbox is empty. New notes arrive here; move them to where they belong."
  ) : place === "home:archive" ? (
    "Nothing is archived. Archived notes stay readable and can be searched; they are only out of the way."
  ) : place === "view:unopened" ? (
    "Every note was opened or changed in the last 6 months."
  ) : openFolder ? (
    <>
      {subFolders.length ? "No notes here yet." : "This folder is empty."} Write a note here, make a folder inside, or drag notes onto it.
      {newButtons}
    </>
  ) : place === "home:area" && !homes?.areas.length ? (
    <>
      No folders yet. Folders keep notes in levels, for example Work › Release › Checks.
      <button className="btn sm" onClick={askFolder}>
        <FolderPlus /> New folder
      </button>
    </>
  ) : place.startsWith("project:") || place === "home:library" ? (
    "No notes here yet. Drag notes onto this place, or press New note."
  ) : (
    "No notes here yet."
  );

  return (
    <div className={cx("notes-layout notes-three", split && "is-split", asTable && "as-table")} data-pane={activeId ? "detail" : "list"} data-rail={shown ? (narrow ? "over" : "open") : "closed"}>
      <button className="notes-back btn sm ghost" aria-label={asTable ? "Back to the table" : "Back to the notes list"} onClick={() => ui.navigate("notes")}>
        <ChevronLeft /> {asTable ? "Back to the table" : "Notes"}
      </button>
      {narrow && drawer && <div className="notes-rail-shade" aria-hidden onClick={closeDrawer} />}
      <div
        ref={slot}
        className="notes-rail-slot"
        onKeyDown={(e) => {
          if (e.key === "Escape" && narrow && !e.defaultPrevented) (e.stopPropagation(), closeDrawer());
        }}
      >
        <HomesRail homes={homes} place={place} onPlace={setPlace} tag={tag} onTag={setTag} onNewView={() => setViewDialog({})} onEditView={(view) => setViewDialog({ view })} onNewFolder={(parent) => setNewFolder({ parent })} onNewNote={(id) => void newNoteIn(id)} footer={tools} />
      </div>
      <aside className="notes-sidebar" aria-label="List of notes">
        <div className="notes-sidebar-head">
          {openFolder && <FolderTrail homes={homes} folder={openFolder.id} onPlace={setPlace} />}
          <div className="notes-head-row">
            <button ref={railButton} className="btn icon sm ghost" aria-label={shown ? "Hide places" : "Show places"} title={shown ? "Hide places" : "Show places: homes, views and tags"} aria-expanded={shown} onClick={() => (narrow ? setDrawer(!drawer) : setRail(shown ? "closed" : "open"))}>
              <PanelLeft />
            </button>
            <h1 className="page-title" title={title}>
              {title}
            </h1>
            <span className="notes-total faint" aria-live="polite">
              {total ?? ""}
              <span className="sr-only"> notes</span>
            </span>
            <div className="notes-view-switch" role="group" aria-label="Show as">
              {(["list", "table"] as const).map((mode) => {
                const [name, Icon] = mode === "list" ? (["List", List] as const) : (["Table", Table2] as const);
                return (
                  <button key={mode} type="button" aria-label={name} title={name} aria-pressed={table.mode === mode} onClick={() => {
                      if (mode === table.mode) return;
                      changeTable({ mode });
                      if (mode === "table" && activeId) ui.navigate("notes"); // the table, not the note that was open
                    }}
                  >
                    <Icon />
                  </button>
                );
              })}
            </div>
            {!asTable && (
            <button className="btn icon sm ghost" aria-label={selecting || selected.size ? "Stop selecting" : "Select several notes"} title={selecting || selected.size ? "Stop selecting (Esc)" : "Select several notes (or press X on a note)"} aria-pressed={selecting || selected.size > 0} onClick={() => (selecting || selected.size ? clear() : setSelecting(true))}>
              <CheckSquare />
            </button>
            )}
            {/* with the places on screen, new folders are made there */}
            {!shown && (
              <button className="btn icon sm ghost" aria-label="New folder" disabled={noRoom} title={newFolderHint} onClick={askFolder}>
                <FolderPlus />
              </button>
            )}
            <button className="btn sm primary notes-add" title="New note" onClick={() => void create()}>
              <Plus /> <span>New note</span>
            </button>
          </div>
          {place === "home:inbox" && (
            <button className="btn sm tidy-open" onClick={openTidy}>
              <Inbox /> Tidy the Inbox
            </button>
          )}
          <div className="notes-find">
          <div className="search-input">
            <Search />
            <input className="input" aria-label="Filter notes" placeholder="Filter notes" value={text} onChange={(e) => setText(e.target.value)} />
          </div>
          {selecting || selected.size > 0 ? (
            <div className="notes-filter selection" role="group" aria-label="Selected notes">
              <span aria-live="polite">{selected.size} selected</span>
              <button className="btn sm" disabled={!selected.size} onClick={() => askMove([...selected])}>
                <FolderInput /> Move to…
              </button>
              <button className="btn sm ghost" disabled={!selected.size} aria-label="Archive the selected notes" title="Archive" onClick={() => void move([...selected], { home: "archive" }, homeName(homes, "archive"))}>
                <Archive />
              </button>
              <button className="btn sm ghost" onClick={() => void allIds(filter, sort).then((ids) => onSelect(ids, true)).catch((e: unknown) => toast.error(errorText(e)))}>
                All {total ?? ""}
              </button>
            </div>
          ) : (
            <div className="notes-filter" role="group" aria-label="Filter by kind">
              {quick && (
              <button
                className="filter-chip notes-all"
                aria-label="All"
                title="Show all: clear the filter"
                onClick={(e) => {
                  // the button goes with the filter: the focus stays in the row
                  e.currentTarget.closest(".notes-find")?.querySelector<HTMLInputElement>(".search-input input")?.focus();
                  setKind(undefined);
                  setStarred(false);
                  setTag(undefined);
                  setText("");
                }}
              >
                <X />
              </button>
              )}
              <button className="filter-chip" aria-pressed={starred} aria-label="Starred" title="Only starred notes" onClick={() => setStarred(!starred)}>
                <Star />
              </button>
              <select className={cx("filter-chip", kind && "on")} aria-label="Kind of note" value={kind ?? ""} onChange={(e) => setKind((e.target.value || undefined) as NoteKind | undefined)}>
                <option value="">Any kind</option>
                {(Object.keys(KIND_META) as NoteKind[]).map((k) => (
                  <option key={k} value={k}>
                    {KIND_META[k].label}
                  </option>
                ))}
              </select>
              {tag && (
                <button className="filter-chip on notes-by-tag" aria-label={`Stop filtering by #${tag}`} title={`#${tag}`} onClick={() => setTag(undefined)}>
                  <span>#{tag}</span> <X />
                </button>
              )}
              {!asTable && (
                <span className={cx("notes-sort-box", sort !== SORTS[0]![0] && "on")} title={`Sort: ${SORTS.find(([id]) => id === sort)?.[1] ?? ""}`}>
                  <ArrowUpDown aria-hidden />
                  <select className="notes-sort" aria-label="Sort notes" value={sort} onChange={(e) => setSort(e.target.value)}>
                    {SORTS.map(([id, label]) => (
                      <option key={id} value={id}>
                        {label}
                      </option>
                    ))}
                  </select>
                </span>
              )}
            </div>
          )}
          </div>
          <FilterSuggestions text={text} onTake={(t) => (setText(t), document.querySelector<HTMLInputElement>('input[aria-label="Filter notes"]')?.focus())} />
        </div>
        {ownView && gone && (
          <div className="notes-offer" role="status">
            <span>This {gone} is gone.</span>
            <button className="btn sm" onClick={() => setViewDialog({ view: ownView })}>
              <FolderInput /> Choose another
            </button>
          </div>
        )}
        {project?.status === "archived" && project.count > 0 && (
          <div className="notes-offer">
            <span>This project is archived.</span>
            <button className="btn sm" onClick={() => void archiveProjectNotes(project.id)}>
              <Archive /> Archive its {project.count === 1 ? "note" : `${project.count} notes`}
            </button>
          </div>
        )}
        {!quick && subFolders.length > 0 && <FolderList homes={homes} folders={subFolders} onPlace={setPlace} />}
        {asTable ? (
          <NoteTable key={place} place={place} filter={filter} activeId={activeId} onOpen={(id) => ui.navigate("notes", id)} onTotal={setTotal} />
        ) : (
        <NotesList folder={openFolder?.id} filter={filter} sort={sort} homes={homes} showHome={!place.startsWith("home:inbox") && !place.startsWith("project:") && !place.startsWith("area:") && place !== "home:library"} activeId={activeId} selected={selected} selecting={selecting} onSelect={onSelect} onOpen={onOpen} onMove={askMove} onTotal={setTotal} empty={empty} after={<FilterSimilar text={settled} total={total} onOpen={(noteId) => ui.navigate("notes", noteId)} />} />
        )}
      </aside>
      {children}
      <NewFolderDialog
        ask={newFolder}
        homes={homes}
        onClose={() => setNewFolder(null)}
        onOpen={(id, startNote) => (startNote ? newNoteIn(id) : (setPlace(`area:${id}`), Promise.resolve(true)))}
        onRemoved={(ids, parent) => ids.some((id) => placeNow.current === `area:${id}`) && setPlace(parent ? `area:${parent}` : "all")}
      />
      <MoveDialog open={!!moving} title={moving && moving.ids.length > 1 ? `Move ${moving.ids.length} notes to` : "Move to"} onClose={() => setMoving(null)} onPick={(d) => moving && void move(moving.ids, d.to, d.path, moving.title)} />
      {viewDialog && (
        <ViewDialog
          view={viewDialog.view}
          start={filter}
          homes={homes}
          onClose={() => setViewDialog(null)}
          onSaved={(v) => {
            setViewDialog(null);
            setPlace(`own:${v.id}`);
          }}
        />
      )}
    </div>
  );
}
