import { keyLabel, pressed } from "../../lib/keymap";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { tryUndo } from "../../lib/tryUndo";
import { CalendarDays, ChevronRight, Clock, Files, Filter, Folder, FolderKanban, FolderOpen, FolderPlus, Hash, type LucideIcon, MoreHorizontal, Plus, Users } from "lucide-react";
import { type CSSProperties, type DragEvent, type ReactNode, useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { toast } from "sonner";
import { api } from "../../lib/api";
import { droppedNotes, FOLDER_MIME, NOTES_MIME } from "../../lib/drop";
import { errorText } from "../../lib/errors";
import { type AreaRow, areaRows, homeName, type HomeId, type Homes, homesApi, type Restructured, type SameName, type NoteView, type Placement, type PlaceId } from "../../lib/noteHomes";
import { countFolders, countNotes, DEEPEST, type Drop, dropAt, inside, isThere, MAX_DEPTH, nudge, sameNameIn, type Spot, whyNotInto, type Zone, zoneAt } from "../../lib/noteTree";
import { usePeople } from "../../lib/queries";
import { cx } from "../../lib/util";
import { TextPromptDialog } from "../ConfirmDialog";
import { tagDepth } from "../NoteTags";
import { AreaDelete } from "./AreaDelete";
import { type FolderActions, FolderDialogs, type FolderJob } from "./FolderDialogs";
import { reshape } from "./folders";
import { HOME_ICON } from "./MoveDialog";
import { moveNotes, refreshHomes } from "./moves";

const FOLDS = "ppos-notes-folds";

/** Which parts of the left column are folded (per browser). Tags and people start folded: they are for looking up. */
function useFolds() {
  const [folds, setFolds] = useState<Record<string, boolean>>(() => {
    try {
      return { tags: true, people: true, ...(JSON.parse(localStorage.getItem(FOLDS) ?? "{}") as Record<string, boolean>) };
    } catch {
      return { tags: true, people: true };
    }
  });
  const toggle = (id: string, to?: boolean) =>
    setFolds((f) => {
      const next = { ...f, [id]: to ?? !f[id] };
      try {
        localStorage.setItem(FOLDS, JSON.stringify(next));
      } catch {
        /* storage can be blocked: the fold just is not remembered */
      }
      return next;
    });
  return { folded: (id: string) => !!folds[id], toggle };
}

interface MenuItem {
  label: string;
  run: () => void;
  danger?: boolean;
  disabled?: boolean;
  /** Said under the label, for example why it can't be chosen. */
  why?: string;
}

/** A small menu beside a row; outside the scrolling column, so it is never cut off. */
function RowMenu({ label, items, icon: Icon = MoreHorizontal }: { label: string; items: MenuItem[]; icon?: LucideIcon }) {
  const [at, setAt] = useState<{ left: number; top: number } | null>(null);
  const button = useRef<HTMLButtonElement>(null);
  const menu = useRef<HTMLDivElement>(null);
  const close = () => {
    setAt(null);
    button.current?.focus();
  };
  useEffect(() => {
    if (!at) return;
    menu.current?.querySelector<HTMLElement>("button:not(:disabled)")?.focus();
    const down = (e: MouseEvent) => {
      const t = e.target as Node;
      if (!menu.current?.contains(t) && !button.current?.contains(t)) setAt(null);
    };
    document.addEventListener("mousedown", down);
    return () => document.removeEventListener("mousedown", down);
  }, [at]);
  const open = () => {
    const r = button.current!.getBoundingClientRect();
    const rem = parseFloat(getComputedStyle(document.documentElement).fontSize) || 14;
    setAt({ left: Math.max(8, Math.min(r.left, window.innerWidth - 16 * rem)), top: Math.max(8, Math.min(r.bottom + 4, window.innerHeight - (items.length * 2.3 + 1.5) * rem)) });
  };
  return (
    <>
      <button ref={button} className="rail-more" aria-label={label} aria-haspopup="menu" aria-expanded={!!at} onClick={() => (at ? setAt(null) : open())}>
        <Icon />
      </button>
      {at &&
        createPortal(
          <div
            ref={menu}
            className="rail-menu"
            role="menu"
            aria-label={label}
            style={{ left: at.left, top: at.top }}
            onKeyDown={(e) => {
              e.stopPropagation(); // app shortcuts do not apply while a menu is open
              const all = [...(menu.current?.querySelectorAll<HTMLElement>("button:not(:disabled)") ?? [])];
              const i = all.indexOf(document.activeElement as HTMLElement);
              if (e.key === "Escape" || e.key === "Tab") {
                e.preventDefault();
                close();
              } else if (e.key === "ArrowDown" || e.key === "ArrowUp") {
                e.preventDefault();
                all[(i + (e.key === "ArrowDown" ? 1 : all.length - 1)) % all.length]?.focus();
              }
            }}
          >
            {items.map((m) => (
              <button
                key={m.label}
                role="menuitem"
                disabled={m.disabled}
                className={cx(m.danger && "danger")}
                onClick={() => {
                  close();
                  m.run();
                }}
              >
                {m.label}
                {m.why && <small>{m.why}</small>}
              </button>
            ))}
          </div>,
          document.body,
        )}
    </>
  );
}

interface RowProps {
  id?: PlaceId;
  place: PlaceId;
  onPick: (id: PlaceId) => void;
  onDropNotes: (ids: string[], to: Placement, where: string) => void;
  icon: LucideIcon;
  emoji?: string | null;
  label: string;
  count?: number;
  depth?: number;
  fold?: { closed: boolean; toggle: () => void };
  drop?: { to: Placement; where: string };
  menu?: ReactNode;
  dim?: boolean;
  hint?: string;
  folder?: FolderRow;
}

/** How a row takes part in dragging folders. */
interface FolderRow {
  areaId?: string;
  /** Start dragging this folder. */
  start?: (e: DragEvent) => void;
  /** A folder is over this part of the row: may it be dropped here, and is it going inside? */
  over: (zone: Zone, row: HTMLElement) => { ok: boolean; inside: boolean };
  leave: () => void;
  drop: () => void;
  /** Ask where to move this folder (key M). */
  ask?: () => void;
  mark?: { zone: Zone; refused: boolean; under: boolean };
}

const HOVER_OPEN_MS = 600;

function Row({ id, place, onPick, onDropNotes, icon: Icon, emoji, label, count, depth = 0, fold, drop, menu, dim, hint, folder }: RowProps) {
  const [over, setOver] = useState(false);
  const active = id !== undefined && id === place;
  const mark = folder?.mark;
  const timer = useRef<number | undefined>(undefined);
  /** A closed folder opens when something is held over it for a moment. */
  const wait = (yes: boolean) => {
    if (!yes || !fold?.closed) {
      window.clearTimeout(timer.current);
      timer.current = undefined;
    } else timer.current ??= window.setTimeout(() => (fold.toggle(), (timer.current = undefined)), HOVER_OPEN_MS);
  };
  useEffect(() => () => window.clearTimeout(timer.current), []);
  const accept = (drop || folder || fold) && {
    onDragOver: (e: DragEvent<HTMLElement>) => {
      if (folder && e.dataTransfer.types.includes(FOLDER_MIME)) {
        const r = e.currentTarget.getBoundingClientRect();
        const to = folder.over(zoneAt(e.clientY - r.top, r.height), e.currentTarget);
        wait(to.inside);
        if (!to.ok) return; // the pointer shows that it can't be dropped, the text beside the row says why
      } else if (e.dataTransfer.types.includes(NOTES_MIME)) {
        wait(true);
        if (!drop) return;
        setOver(true);
      } else return;
      e.preventDefault();
      e.dataTransfer.dropEffect = "move";
    },
    onDragLeave: (e: DragEvent<HTMLElement>) => {
      if (e.currentTarget.contains(e.relatedTarget as Node | null)) return; // still on the row
      wait(false);
      setOver(false);
      folder?.leave();
    },
    onDrop: (e: DragEvent) => {
      e.preventDefault();
      wait(false);
      setOver(false);
      if (e.dataTransfer.types.includes(FOLDER_MIME)) return folder?.drop();
      if (!drop) return;
      const ids = droppedNotes(e);
      if (ids.length) onDropNotes(ids, drop.to, drop.where);
    },
  };
  return (
    <li
      className={cx("rail-row", active && "active", (over || (mark?.zone === "inside" && !mark.refused)) && "drop-over", dim && "dim")}
      style={{ "--depth": depth, "--line": depth + (mark?.under ? 1 : 0) } as CSSProperties}
      data-area={folder?.areaId}
      data-drop={mark && (mark.refused ? "refused" : mark.zone)}
      draggable={!!folder?.start}
      onDragStart={folder?.start}
      {...accept}
    >
      {fold ? (
        <button className={cx("rail-fold", !fold.closed && "open")} aria-label={`${fold.closed ? "Show" : "Hide"} what is in ${label}`} aria-expanded={!fold.closed} onClick={fold.toggle}>
          <ChevronRight />
        </button>
      ) : (
        <span className="rail-fold" />
      )}
      <button className="rail-place" aria-current={active ? "page" : undefined} title={hint} aria-keyshortcuts={folder?.ask && (keyLabel("list.move") || undefined)} onClick={() => (id !== undefined ? onPick(id) : fold?.toggle())} onKeyDown={folder?.ask && ((e) => pressed(e.nativeEvent, "list.move") && (e.preventDefault(), e.stopPropagation(), folder.ask!()))}>
        {emoji ? <span className="rail-emoji">{emoji}</span> : <Icon />}
        <span className="rail-label">{label}</span>
        {!!count && <span className="rail-count">{count}</span>}
      </button>
      {menu && <span className="rail-menus">{menu}</span>}
    </li>
  );
}

interface Naming {
  title: string;
  label: string;
  initial?: string;
  submit: string;
  mayBeEmpty?: boolean;
  save: (v: string) => Promise<unknown>;
}

export interface HomesRailProps {
  homes: Homes | undefined;
  place: PlaceId;
  onPlace: (id: PlaceId) => void;
  tag: string | undefined;
  onTag: (tag: string | undefined) => void;
  onNewView: () => void;
  onEditView: (v: NoteView) => void;
  /** Ask for a new folder inside this one (null: at the top). */
  onNewFolder: (parent: string | null) => void;
  onNewNote: (areaId: string) => void;
  footer: ReactNode;
}

/** The left part of Notes: the homes (every note is in exactly one), saved views, and tags. */
export function HomesRail({ homes, place, onPlace, tag, onTag, onNewView, onEditView, onNewFolder, onNewNote, footer }: HomesRailProps) {
  const qc = useQueryClient();
  const folds = useFolds();
  const { data: people = [] } = usePeople();
  const { data: tags = [] } = useQuery({ queryKey: ["notes", "tags"], queryFn: api.noteTags, staleTime: 15_000 });
  const [naming, setNaming] = useState<Naming | null>(null);
  const [deleting, setDeleting] = useState<AreaRow | null>(null);
  const [job, setJob] = useState<FolderJob | null>(null);
  const areas = areaRows(homes?.areas ?? []);
  const count = (h: HomeId) => homes?.homes.find((x) => x.home === h)?.count ?? 0;
  const attempt = async (run: () => Promise<unknown>) => {
    try {
      await run();
    } catch (e) {
      toast.error(errorText(e));
    }
    refreshHomes(qc);
  };

  // ---------------------------------------------------------------- reshaping the folders
  const all = homes?.areas ?? [];
  const rail = useRef<HTMLElement>(null);
  const placeNow = useRef(place);
  placeNow.current = place;
  const view = (to?: (r: Restructured) => PlaceId) => ({ place: () => placeNow.current, show: onPlace, to });
  const nameOf = (id: string | null) => areas.find((x) => x.id === id)?.name ?? homeName(homes, "area");
  /** Show where the folder is now, and keep the keyboard on it. */
  const reveal = (id: string, parent: string | null) => {
    folds.toggle("areas", false);
    for (let p = parent; p; p = areas.find((x) => x.id === p)?.parent_id ?? null) folds.toggle(p, false);
    window.setTimeout(() => {
      if (document.activeElement && document.activeElement !== document.body && !rail.current?.contains(document.activeElement)) return;
      rail.current?.querySelector<HTMLElement>(`[data-area="${id}"] .rail-place`)?.focus();
    }, 60);
  };
  const moveFolder = async (a: AreaRow, to: Spot, how: SameName = "refuse") => {
    if (isThere(all, a.id, to)) return void toast(`“${a.name}” is already there`);
    const twin = sameNameIn(all, a.id, to.parent_id);
    if (twin && how === "refuse") return setJob({ kind: "same", area: a, spot: to, twin: areas.find((x) => x.id === twin.id)! });
    const next = all.find((x) => x.id === to.before);
    const with_ = [inside(all, a.id).size > 1 && countFolders(inside(all, a.id).size - 1), a.total && countNotes(a.total)].filter(Boolean).join(" and ");
    const merged = how === "merge" && twin;
    const r = await reshape(
      () => homesApi.moveArea(a.id, { ...to, same_name: how }),
      (x) =>
        merged
          ? { title: `“${a.name}” merged into the one in ${nameOf(to.parent_id)}` }
          : to.parent_id === a.parent_id
            ? { title: `“${x.name}” is now ${next ? `above “${next.name}”` : "the last one"}` }
            : { title: `“${x.name}” moved ${to.parent_id ? `into “${nameOf(to.parent_id)}”` : `to the top of ${nameOf(null)}`}`, description: with_ && `With ${with_}.` },
      view(() => `area:${merged ? merged.id : a.id}`),
    );
    if (r) reveal(merged ? merged.id : a.id, to.parent_id);
  };
  const act: FolderActions = {
    move: (a, to) => (to.parent_id === a.parent_id ? void toast(`“${a.name}” is already there`) : void moveFolder(a, to)), // the list has no order to choose
    settle: (a, to, how) => void moveFolder(a, to, how),
    merge: (a, into) =>
      void reshape(() => homesApi.mergeArea(a.id, into), (r) => ({ title: `“${a.name}” merged into “${r.name}”`, description: a.total ? `${countNotes(a.total)} came along.` : undefined }), view(() => `area:${into}`)).then((r) => r && reveal(into, areas.find((x) => x.id === into)?.parent_id ?? null)),
    toProject: (a) =>
      void reshape(
        () => homesApi.areaToProject(a.id),
        (r) => (r.name === a.name ? { title: `“${a.name}” is a project now`, description: a.total ? `With ${countNotes(a.total)}.` : undefined } : { title: `“${a.name}” is now the project “${r.name}”`, description: `There is a project “${a.name}” already.` }),
        view((r) => `project:${r.new_project}`),
      ).then((r) => r && folds.toggle("projects", false)),
    moveAll: (from, d, sub) => void reshape(() => homesApi.moveAll(from, d.to, sub), (r) => ({ title: `${countNotes(from.area_id && sub ? (areas.find((x) => x.id === from.area_id)?.total ?? r.moved) : r.moved)} moved to ${d.path}` }), view()),
  };
  const toFolder = (p: { id: string; name: string }) =>
    void reshape(() => homesApi.projectToArea(p.id), (r) => ({ title: `${countNotes(r.moved)} of “${p.name}” moved to the new folder “${r.name}”`, description: "The project stays, with its tasks." }), view()).then((r) => r && reveal(r.new_areas[0]!, null));

  // the folder that is open is always visible in the tree, wherever it was opened from
  const openId = place.startsWith("area:") ? place.slice(5) : null;
  const openKnown = !!openId && all.some((a) => a.id === openId);
  useEffect(() => {
    if (!openKnown) return;
    folds.toggle("areas", false);
    for (let p = all.find((a) => a.id === openId)?.parent_id; p; p = all.find((a) => a.id === p)?.parent_id) folds.toggle(p, false);
    const t = window.setTimeout(() => rail.current?.querySelector(`[data-area="${openId}"]`)?.scrollIntoView?.({ block: "nearest" }), 60);
    return () => window.clearTimeout(t);
  }, [openId, openKnown]); // eslint-disable-line react-hooks/exhaustive-deps

  // dragging a folder: what is dragged, and what dropping it on the row under the pointer would do
  const [dragged, setDragged] = useState<string | null>(null);
  const [aim, setAim] = useState<{ row: string; drop: Drop; under: boolean; tip: string; at: { left: number; top: number } } | null>(null);
  const endDrag = () => {
    setDragged(null);
    setAim(null);
  };
  useEffect(() => {
    if (!dragged) return;
    document.addEventListener("dragend", endDrag);
    return () => document.removeEventListener("dragend", endDrag);
  }, [dragged]);
  const tipFor = (a: AreaRow, drop: Drop) => {
    if (drop.refused) return drop.refused;
    const twin = sameNameIn(all, a.id, drop.parent_id);
    if (twin) return `“${twin.name}” is there already: merge them or keep both`;
    if (drop.zone === "inside" || drop.parent_id !== a.parent_id) return drop.parent_id ? `Into “${nameOf(drop.parent_id)}”` : `To the top of ${nameOf(null)}`;
    return drop.before ? `Above “${nameOf(drop.before)}”` : "To the end";
  };
  /** `over`: the folder of the row, or null for the row "Folders". */
  const folderRow = (over: AreaRow | null): FolderRow => {
    const row = over?.id ?? "top";
    const open = !!over?.hasChildren && !folds.folded(over.id);
    return {
      areaId: over?.id,
      start: over
        ? (e) => {
            e.dataTransfer.setData(FOLDER_MIME, over.id);
            e.dataTransfer.setData("text/plain", over.name);
            e.dataTransfer.effectAllowed = "move";
            setDragged(over.id);
          }
        : undefined,
      over: (zone, el) => {
        const a = areas.find((x) => x.id === dragged);
        if (!a) return { ok: false, inside: false }; // from another window
        const top: Spot = { parent_id: null, before: null };
        const drop: Drop = over ? dropAt(all, a.id, over, zone, open) : { ...top, zone: "inside", refused: whyNotInto(all, a.id, null), still: isThere(all, a.id, top) };
        const ok = !drop.still && !drop.refused;
        const r = el.getBoundingClientRect();
        // a folder held over itself is not a mistake to point out
        const next = drop.still || over?.id === a.id ? null : { row, drop, under: zone === "after" && open, tip: tipFor(a, drop), at: { left: r.right + 8, top: r.top } };
        setAim((old) => (old && next && old.row === next.row && old.drop.zone === next.drop.zone && old.at.top === next.at.top ? old : next));
        return { ok, inside: drop.zone === "inside" && over?.id !== a.id };
      },
      leave: () => setAim((old) => (old?.row === row ? null : old)),
      drop: () => {
        const a = areas.find((x) => x.id === dragged);
        const to = aim?.row === row ? aim.drop : null;
        endDrag();
        if (a && to && !to.refused && !to.still) void moveFolder(a, { parent_id: to.parent_id, before: to.before });
      },
      ask: over ? () => setJob({ kind: "move", area: over }) : undefined,
      mark: aim?.row === row ? { zone: aim.drop.zone, refused: !!aim.drop.refused, under: aim.under } : undefined,
    };
  };

  const homeMenu = (h: HomeId) => (
    <RowMenu
      label={`More for ${homeName(homes, h)}`}
      items={[
        ...(h === "inbox" ? [{ label: "Move everything in here to…", run: () => setJob({ kind: "all", from: { home: h }, id: `home:${h}`, count: count(h) }), disabled: !count(h) }] : []),
        {
          label: "Rename…",
          run: () =>
            setNaming({
              title: `Rename “${homeName(homes, h)}”`,
              label: `Leave it empty for the standard name (${homes?.homes.find((x) => x.home === h)?.standard_name ?? ""})`,
              initial: homeName(homes, h),
              submit: "Rename",
              mayBeEmpty: true,
              save: (v) => homesApi.renameHome(h, v),
            }),
        },
      ]}
    />
  );
  const areaMenu = (a: AreaRow) => {
    const step = (label: string, by: -1 | 1): MenuItem => {
      const to = nudge(all, a.id, by);
      return { label, run: () => to && void moveFolder(a, to), disabled: !to };
    };
    return (
      <RowMenu
        label={`More for ${a.name}`}
        items={[
          { label: "New folder inside…", run: () => onNewFolder(a.id), disabled: a.depth >= MAX_DEPTH - 1 },
          { label: "Rename…", run: () => setNaming({ title: `Rename “${a.name}”`, label: "Name", initial: a.name, submit: "Rename", save: (v) => homesApi.updateArea(a.id, { name: v }) }) },
          { label: "Move to…", run: () => setJob({ kind: "move", area: a }) },
          step("Move up", -1),
          step("Move down", 1),
          { label: "Merge into…", run: () => setJob({ kind: "merge", area: a }), disabled: areas.length < 2 },
          { label: "Move everything in here to…", run: () => setJob({ kind: "all", from: { home: "area", area_id: a.id }, id: `area:${a.id}`, count: a.total, area: a }), disabled: !a.total },
          { label: "Turn into a project", run: () => (a.hasChildren ? setJob({ kind: "project", area: a }) : act.toProject(a)) },
          { label: "Delete…", run: () => setDeleting(a), danger: true },
        ]}
      />
    );
  };
  const addMenu = (a: AreaRow) => (
    <RowMenu
      label={`New in ${a.name}`}
      icon={Plus}
      items={[
        { label: "New note here", run: () => onNewNote(a.id) },
        { label: "New folder inside…", run: () => onNewFolder(a.id), disabled: a.depth >= MAX_DEPTH - 1, why: a.depth >= MAX_DEPTH - 1 ? DEEPEST : undefined },
      ]}
    />
  );
  const projectMenu = (p: Homes["projects"][number]) => (
    <RowMenu
      label={`More for ${p.name}`}
      items={[
        { label: "Move everything in here to…", run: () => setJob({ kind: "all", from: { home: "project", project_id: p.id }, id: `project:${p.id}`, count: p.count }), disabled: !p.count },
        { label: "Turn its notes into a folder", run: () => toFolder(p), disabled: !p.count },
      ]}
    />
  );
  const removeView = (v: NoteView) =>
    void attempt(async () => {
      await homesApi.deleteView(v.id);
      if (place === `own:${v.id}`) onPlace("all");
      toast(`View “${v.name}” removed`, { description: "Your notes are not touched.", duration: 10_000, action: { label: "Undo", onClick: () => tryUndo(() => homesApi.addView(v.name, v.filter).then(() => refreshHomes(qc))) } });
    });

  const common = { place, onPick: onPlace, onDropNotes: (ids: string[], to: Placement, where: string) => void moveNotes(ids, to, where) };
  const simple = (h: HomeId) => (
    <Row {...common} id={`home:${h}`} icon={HOME_ICON[h]} label={homeName(homes, h)} count={h === "archive" ? undefined : count(h)} drop={{ to: { home: h }, where: homeName(homes, h) }} menu={homeMenu(h)} />
  );
  const foldOf = (id: string) => ({ closed: folds.folded(id), toggle: () => folds.toggle(id) });
  // a folder is shown when every folder above it is open
  const openAreas: AreaRow[] = [];
  let closedAt: number | null = null;
  for (const a of areas) {
    if (closedAt !== null && a.depth > closedAt) continue;
    closedAt = a.hasChildren && folds.folded(a.id) ? a.depth : null;
    openAreas.push(a);
  }

  return (
    <nav ref={rail} className="notes-rail" aria-label="Places for notes">
      <div className="notes-rail-scroll">
        <ul>
          <Row {...common} id="all" icon={Files} label="All notes" hint="Every note that is not archived" />
          {simple("inbox")}
          <Row {...common} id="home:project" icon={FolderKanban} label={homeName(homes, "project")} count={folds.folded("projects") ? count("project") : undefined} fold={homes?.projects.length ? foldOf("projects") : undefined} menu={homeMenu("project")} />
          {!folds.folded("projects") &&
            homes?.projects.map((p) => {
              const archived = p.status === "archived";
              return (
                <Row key={p.id} {...common} id={`project:${p.id}`} icon={FolderKanban} emoji={p.emoji} label={p.name} count={p.count} depth={1} dim={archived} hint={archived ? "This project is archived; its notes are still here" : undefined} menu={projectMenu(p)} drop={archived ? undefined : { to: { home: "project", project_id: p.id }, where: p.name }} />
              );
            })}
          <Row
            {...common}
            id="home:area"
            icon={areas.length && !folds.folded("areas") ? FolderOpen : Folder}
            label={homeName(homes, "area")}
            count={folds.folded("areas") ? count("area") : undefined}
            fold={areas.length ? foldOf("areas") : undefined}
            folder={folderRow(null)}
            menu={
              <>
                {homeMenu("area")}
                {areas.length > 0 && (
                  <button className="rail-more" aria-label="New folder" title="New folder" onClick={() => onNewFolder(null)}>
                    <Plus />
                  </button>
                )}
              </>
            }
          />
          {homes && !areas.length && (
            <li className="rail-empty">
              <span className="faint">Folders keep notes in levels, for example Work › Release › Checks.</span>
              <button className="btn sm" onClick={() => onNewFolder(null)}>
                <FolderPlus /> New folder
              </button>
            </li>
          )}
          {!folds.folded("areas") &&
            openAreas.map((a) => (
              <Row key={a.id} {...common} id={`area:${a.id}`} icon={(a.hasChildren && !folds.folded(a.id)) || place === `area:${a.id}` ? FolderOpen : Folder} label={a.name} count={a.hasChildren && folds.folded(a.id) ? a.total : a.count} depth={a.depth + 1} fold={a.hasChildren ? foldOf(a.id) : undefined} drop={{ to: { home: "area", area_id: a.id }, where: a.path.join(" › ") }} menu={<>{areaMenu(a)}{addMenu(a)}</>} folder={folderRow(a)} dim={dragged === a.id} hint={`${a.path.join(" › ")}\nDrag it to another place, or press ${keyLabel("list.move")} to move it`} />
            ))}
          {simple("library")}
          {simple("archive")}
        </ul>

        <div className="rail-head">
          <h2>Views</h2>
          <button className="rail-more" aria-label="New view" title="Save a filter as a view" onClick={onNewView}>
            <Plus />
          </button>
        </div>
        <ul>
          <Row {...common} id="view:week" icon={CalendarDays} label="This week" hint="Notes changed since the start of the week" />
          <Row {...common} icon={Users} label="By person" fold={foldOf("people")} hint="Notes that link to a person or name them" />
          {!folds.folded("people") &&
            (people.length ? people.map((p) => <Row key={p.id} {...common} id={`person:${p.id}`} icon={Users} label={p.name} depth={1} />) : <li className="rail-note faint">People you meet with appear here.</li>)}
          <Row {...common} id="view:unopened" icon={Clock} label="Not opened in 6 months" hint="Neither opened nor changed for 6 months: good candidates for the Archive" />
          {homes?.views.map((v) => (
            <Row
              key={v.id}
              {...common}
              id={`own:${v.id}`}
              icon={Filter}
              label={v.name}
              menu={
                <RowMenu
                  label={`More for ${v.name}`}
                  items={[
                    { label: "Edit…", run: () => onEditView(v) },
                    { label: "Remove", run: () => removeView(v), danger: true },
                  ]}
                />
              }
            />
          ))}
        </ul>

        {tags.length > 0 && (
          <>
            <div className="rail-head">
              <button className={cx("rail-head-fold", !folds.folded("tags") && "open")} aria-expanded={!folds.folded("tags")} onClick={() => folds.toggle("tags")}>
                <ChevronRight /> Tags <span className="rail-count">{tags.length}</span>
              </button>
            </div>
            {!folds.folded("tags") && (
              <div className="rail-tags" role="group" aria-label="Filter by tag">
                {tags.map((t) => (
                  <button key={t.tag} className="rail-tag" aria-pressed={tag === t.tag} style={{ "--depth": tagDepth(t.tag) } as CSSProperties} title={`#${t.tag}: ${t.count} note${t.count === 1 ? "" : "s"}`} onClick={() => onTag(tag === t.tag ? undefined : t.tag)}>
                    <Hash />
                    <span className="rail-label">{t.tag.slice(t.tag.lastIndexOf("/") + 1)}</span>
                    <span className="rail-count">{t.count}</span>
                  </button>
                ))}
              </div>
            )}
          </>
        )}
      </div>
      <div className="notes-rail-foot">{footer}</div>

      <TextPromptDialog
        open={!!naming}
        title={naming?.title ?? ""}
        label={naming?.label ?? ""}
        initial={naming?.initial}
        submitLabel={naming?.submit}
        validate={(v) => (!naming?.mayBeEmpty && !v.trim() ? "Type a name first." : v.trim().length > 80 ? "Use at most 80 characters." : null)}
        onSubmit={async (v) => {
          await naming?.save(v.trim());
          refreshHomes(qc);
          setNaming(null);
        }}
        onClose={() => setNaming(null)}
      />
      <FolderDialogs job={job} homes={homes} act={act} onClose={() => setJob(null)} />
      {aim &&
        createPortal(
          <div className={cx("rail-drop-tip", aim.drop.refused && "no")} style={aim.at} aria-hidden>
            {aim.tip}
          </div>,
          document.body,
        )}
      {deleting && <AreaDelete area={deleting} homes={homes} onClose={() => setDeleting(null)} onDeleted={() => place.startsWith("area:") && onPlace("all")} />}
    </nav>
  );
}
