import { useQuery, useQueryClient } from "@tanstack/react-query";
import { CalendarDays, ChevronRight, Clock, Files, Filter, Folder, FolderKanban, Hash, type LucideIcon, MoreHorizontal, Plus, Users } from "lucide-react";
import { type CSSProperties, type DragEvent, type ReactNode, useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { toast } from "sonner";
import { api } from "../../lib/api";
import { droppedNotes, NOTES_MIME } from "../../lib/drop";
import { errorText } from "../../lib/errors";
import { type AreaRow, areaRows, homeName, type HomeId, type Homes, homesApi, type NoteView, nudge, type Placement, type PlaceId } from "../../lib/noteHomes";
import { usePeople } from "../../lib/queries";
import { cx } from "../../lib/util";
import { TextPromptDialog } from "../ConfirmDialog";
import { tagDepth } from "../NoteTags";
import { AreaDelete } from "./AreaDelete";
import { HOME_ICON, MoveDialog } from "./MoveDialog";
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
}

/** A small menu beside a row; outside the scrolling column, so it is never cut off. */
function RowMenu({ label, items }: { label: string; items: MenuItem[] }) {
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
        <MoreHorizontal />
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
}

function Row({ id, place, onPick, onDropNotes, icon: Icon, emoji, label, count, depth = 0, fold, drop, menu, dim, hint }: RowProps) {
  const [over, setOver] = useState(false);
  const active = id !== undefined && id === place;
  const accept = drop && {
    onDragOver: (e: DragEvent) => {
      if (!e.dataTransfer.types.includes(NOTES_MIME)) return;
      e.preventDefault();
      e.dataTransfer.dropEffect = "move";
      setOver(true);
    },
    onDragLeave: () => setOver(false),
    onDrop: (e: DragEvent) => {
      e.preventDefault();
      setOver(false);
      const ids = droppedNotes(e);
      if (ids.length) onDropNotes(ids, drop.to, drop.where);
    },
  };
  return (
    <li className={cx("rail-row", active && "active", over && "drop-over", dim && "dim")} style={{ "--depth": depth } as CSSProperties} {...accept}>
      {fold ? (
        <button className={cx("rail-fold", !fold.closed && "open")} aria-label={`${fold.closed ? "Show" : "Hide"} what is in ${label}`} aria-expanded={!fold.closed} onClick={fold.toggle}>
          <ChevronRight />
        </button>
      ) : (
        <span className="rail-fold" />
      )}
      <button className="rail-place" aria-current={active ? "page" : undefined} title={hint} onClick={() => (id !== undefined ? onPick(id) : fold?.toggle())}>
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
  footer: ReactNode;
}

/** The left part of Notes: the homes (every note is in exactly one), saved views, and tags. */
export function HomesRail({ homes, place, onPlace, tag, onTag, onNewView, onEditView, footer }: HomesRailProps) {
  const qc = useQueryClient();
  const folds = useFolds();
  const { data: people = [] } = usePeople();
  const { data: tags = [] } = useQuery({ queryKey: ["notes", "tags"], queryFn: api.noteTags, staleTime: 15_000 });
  const [naming, setNaming] = useState<Naming | null>(null);
  const [deleting, setDeleting] = useState<AreaRow | null>(null);
  const [placing, setPlacing] = useState<AreaRow | null>(null);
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

  const addArea = (parent: AreaRow | null) =>
    setNaming({
      title: parent ? `New folder in “${parent.name}”` : "New area",
      label: parent ? "Name" : "An ongoing topic, for example Career, Team or Health",
      submit: "Create",
      save: async (v) => {
        const a = await homesApi.addArea(v, parent?.id ?? null);
        folds.toggle("areas", false);
        if (parent) folds.toggle(parent.id, false);
        await qc.refetchQueries({ queryKey: ["notes", "homes"] }); // known before it is shown
        onPlace(`area:${a.id}`);
      },
    });
  const homeMenu = (h: HomeId) => (
    <RowMenu
      label={`More for ${homeName(homes, h)}`}
      items={[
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
    const shift = (by: -1 | 1) => () =>
      void attempt(async () => {
        for (const s of nudge(homes?.areas ?? [], a.id, by) ?? []) await homesApi.updateArea(s.id, { position: s.position });
      });
    return (
      <RowMenu
        label={`More for ${a.name}`}
        items={[
          { label: "New folder inside…", run: () => addArea(a), disabled: a.depth >= 3 },
          { label: "Rename…", run: () => setNaming({ title: `Rename “${a.name}”`, label: "Name", initial: a.name, submit: "Rename", save: (v) => homesApi.updateArea(a.id, { name: v }) }) },
          { label: "Move up", run: shift(-1), disabled: !nudge(homes?.areas ?? [], a.id, -1) },
          { label: "Move down", run: shift(1), disabled: !nudge(homes?.areas ?? [], a.id, 1) },
          { label: "Put into another area…", run: () => setPlacing(a) },
          ...(a.parent_id ? [{ label: "Make it a top area", run: () => void attempt(() => homesApi.updateArea(a.id, { parent_id: null })) }] : []),
          { label: "Delete…", run: () => setDeleting(a), danger: true },
        ]}
      />
    );
  };
  const removeView = (v: NoteView) =>
    void attempt(async () => {
      await homesApi.deleteView(v.id);
      if (place === `own:${v.id}`) onPlace("all");
      toast(`View “${v.name}” removed`, { description: "Your notes are not touched.", duration: 10_000, action: { label: "Undo", onClick: () => void attempt(() => homesApi.addView(v.name, v.filter)) } });
    });

  const common = { place, onPick: onPlace, onDropNotes: (ids: string[], to: Placement, where: string) => void moveNotes(ids, to, where) };
  const simple = (h: HomeId) => (
    <Row {...common} id={`home:${h}`} icon={HOME_ICON[h]} label={homeName(homes, h)} count={h === "archive" ? undefined : count(h)} drop={{ to: { home: h }, where: homeName(homes, h) }} menu={homeMenu(h)} />
  );
  const foldOf = (id: string) => ({ closed: folds.folded(id), toggle: () => folds.toggle(id) });
  // an area is shown when every folder above it is open
  const openAreas: AreaRow[] = [];
  let closedAt: number | null = null;
  for (const a of areas) {
    if (closedAt !== null && a.depth > closedAt) continue;
    closedAt = a.hasChildren && folds.folded(a.id) ? a.depth : null;
    openAreas.push(a);
  }

  return (
    <nav className="notes-rail" aria-label="Places for notes">
      <div className="notes-rail-scroll">
        <ul>
          <Row {...common} id="all" icon={Files} label="All notes" hint="Every note that is not archived" />
          {simple("inbox")}
          <Row {...common} id="home:project" icon={FolderKanban} label={homeName(homes, "project")} count={folds.folded("projects") ? count("project") : undefined} fold={homes?.projects.length ? foldOf("projects") : undefined} menu={homeMenu("project")} />
          {!folds.folded("projects") &&
            homes?.projects.map((p) => {
              const archived = p.status === "archived";
              return (
                <Row key={p.id} {...common} id={`project:${p.id}`} icon={FolderKanban} emoji={p.emoji} label={p.name} count={p.count} depth={1} dim={archived} hint={archived ? "This project is archived; its notes are still here" : undefined} drop={archived ? undefined : { to: { home: "project", project_id: p.id }, where: p.name }} />
              );
            })}
          <Row
            {...common}
            id="home:area"
            icon={Folder}
            label={homeName(homes, "area")}
            count={folds.folded("areas") ? count("area") : undefined}
            fold={areas.length ? foldOf("areas") : undefined}
            menu={
              <>
                <button className="rail-more" aria-label="New area" title="New area" onClick={() => addArea(null)}>
                  <Plus />
                </button>
                {homeMenu("area")}
              </>
            }
          />
          {!folds.folded("areas") &&
            openAreas.map((a) => (
              <Row key={a.id} {...common} id={`area:${a.id}`} icon={Folder} label={a.name} count={a.hasChildren && folds.folded(a.id) ? a.total : a.count} depth={a.depth + 1} fold={a.hasChildren ? foldOf(a.id) : undefined} drop={{ to: { home: "area", area_id: a.id }, where: a.path.join(" › ") }} menu={areaMenu(a)} />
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
      <MoveDialog
        open={!!placing}
        title={`Put “${placing?.name ?? ""}” into`}
        canCreate={false}
        // not into itself or a folder inside it
        only={(d) => d.group === "area" && !!placing && !areas.some((a) => `area:${a.id}` === d.id && placing.path.every((name, i) => a.path[i] === name))}
        onClose={() => setPlacing(null)}
        onPick={(d) => placing && void attempt(() => homesApi.updateArea(placing.id, { parent_id: d.to.area_id }))}
      />
      {deleting && <AreaDelete area={deleting} homes={homes} onClose={() => setDeleting(null)} onDeleted={() => place.startsWith("area:") && onPlace("all")} />}
    </nav>
  );
}
