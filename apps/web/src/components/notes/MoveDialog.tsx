import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Command } from "cmdk";
import { Archive, Folder, FolderInput, FolderKanban, FolderPlus, Inbox, Library, type LucideIcon, Search } from "lucide-react";
import { type ReactNode, useState } from "react";
import { toast } from "sonner";
import { errorText } from "../../lib/errors";
import { describeHome, type Destination, destinations, homeName, HOMES_KEY, type HomeId, type Homes, homesApi, rankPlaces } from "../../lib/noteHomes";
import type { Note } from "../../lib/types";
import { Dialog } from "../primitives";
import { moveNotes, refreshHomes } from "./moves";
import "../../styles/note-homes.css";

export const HOME_ICON: Record<HomeId, LucideIcon> = { inbox: Inbox, project: FolderKanban, area: Folder, library: Library, archive: Archive };
export const useHomes = () => useQuery({ queryKey: HOMES_KEY, queryFn: homesApi.homes, staleTime: 10_000 });

const icon = (d: Destination) => (d.group === "home" ? HOME_ICON[d.to.home] : d.group === "project" ? FolderKanban : Folder);

interface MoveDialogProps {
  open: boolean;
  title: string;
  currentId?: string;
  canCreate?: boolean;
  /** What can be chosen; every home when not given. */
  places?: (homes: Homes) => Destination[];
  /** Why a place can't be chosen (shown beside it), or null. */
  refuse?: (d: Destination) => string | null;
  /** A choice above the list. */
  extra?: ReactNode;
  onPick: (d: Destination) => void;
  onClose: () => void;
}

/** "Move to…": every home in one searchable list. Type a new name to make a folder on the way. */
export function MoveDialog({ open, title, currentId, places = destinations, refuse, extra, canCreate = true, onPick, onClose }: MoveDialogProps) {
  return (
    <Dialog open={open} onClose={onClose} label={title} width={520}>
      {open && <MoveBody {...{ title, currentId, places, refuse, extra, canCreate, onPick, onClose }} />}
    </Dialog>
  );
}

function MoveBody({ title, currentId, places = destinations, refuse, extra, canCreate, onPick, onClose }: Omit<MoveDialogProps, "open">) {
  const qc = useQueryClient();
  const { data: homes, isError } = useHomes();
  const [q, setQ] = useState("");
  const all = homes ? places(homes) : [];
  const name = q.trim().replace(/\s+/g, " ");
  const isNew = canCreate && !!name && !!homes && !all.some((d) => d.label.toLowerCase() === name.toLowerCase());
  const pick = (d: Destination) => {
    onClose();
    onPick(d);
  };
  const create = async () => {
    try {
      const a = await homesApi.addArea(name);
      refreshHomes(qc);
      pick({ id: `area:${a.id}`, label: a.name, path: `${homeName(homes, "area")} › ${a.name}`, group: "area", to: { home: "area", area_id: a.id }, depth: 0 });
    } catch (e) {
      toast.error(errorText(e));
    }
  };
  // typed: one list, the best fit first, so Enter takes what is on top; otherwise grouped like the left column
  const groups: [string, Destination[]][] = name
    ? [["Places", rankPlaces(all, name)]]
    : [
        ["Places", all.filter((d) => d.group === "home")],
        [homeName(homes, "project"), all.filter((d) => d.group === "project")],
        [homeName(homes, "area"), all.filter((d) => d.group === "area")],
      ];
  return (
    <Command label={title} loop shouldFilter={false}>
      <div style={{ position: "relative" }}>
        <Search className="cmdk-search-icon" />
        <Command.Input value={q} onValueChange={setQ} placeholder={`${title}…`} autoFocus />
      </div>
      {extra}
      <Command.List>
        <Command.Empty>{isError ? "Can’t load your places. Try again in a moment." : homes ? `Nothing called “${name}”.` : "Loading…"}</Command.Empty>
        {groups.map(
          ([heading, rows]) =>
            rows.length > 0 && (
              <Command.Group key={heading} heading={heading}>
                {rows.map((d) => {
                  const Icon = icon(d);
                  const no = refuse?.(d) ?? null;
                  return (
                    <Command.Item key={d.id} value={d.id} disabled={!!no} onSelect={() => pick(d)} style={!name && d.depth ? { paddingLeft: `${0.7143 + d.depth * 1.1}rem` } : undefined}>
                      {d.emoji ? <span className="dest-emoji">{d.emoji}</span> : <Icon />}
                      <span>{d.label}</span>
                      {name && d.group !== "home" && <span className="cmd-snippet">{d.path}</span>}
                      {no && <span className="cmd-hint dest-no">{no}</span>}
                      {!no && d.id === currentId && <span className="cmd-hint">here now</span>}
                    </Command.Item>
                  );
                })}
              </Command.Group>
            ),
        )}
        {isNew && (
          <Command.Group heading="New">
            <Command.Item value="new" onSelect={() => void create()}>
              <FolderPlus />
              <span>New folder “{name}”</span>
            </Command.Item>
          </Command.Group>
        )}
      </Command.List>
    </Command>
  );
}

/** Where the open note lives; click to move it. Works on a locked note too: only the text is locked. */
export function NoteHomeButton({ note }: { note: Note }) {
  const { data: homes } = useHomes();
  const [open, setOpen] = useState(false);
  const here = describeHome(note, homes);
  const Icon = HOME_ICON[note.home ?? "inbox"];
  return (
    <>
      <button type="button" className="prop-select note-home" aria-label={`Move to… (now in ${here.path})`} title={`In ${here.path}. Click to move it`} onClick={() => setOpen(true)}>
        <Icon size={13} /> <span>{here.short}</span>
        <FolderInput size={12} className="faint" />
      </button>
      <MoveDialog open={open} title="Move to" currentId={here.id} onClose={() => setOpen(false)} onPick={(d) => void moveNotes([note.id], d.to, d.path, note.title)} />
    </>
  );
}
