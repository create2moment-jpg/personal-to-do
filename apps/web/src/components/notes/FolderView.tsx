import { useQueryClient } from "@tanstack/react-query";
import { ChevronRight, Folder } from "lucide-react";
import { Fragment, useState } from "react";
import { droppedNotes, NOTES_MIME } from "../../lib/drop";
import { areaRows, homeName, type Homes, type NoteArea, type PlaceId } from "../../lib/noteHomes";
import { countNotes } from "../../lib/noteTree";
import { cx } from "../../lib/util";
import { moveNotes } from "./moves";

/** Where the open folder is, from the top; every step can be clicked. */
export function FolderTrail({ homes, folder, onPlace }: { homes: Homes | undefined; folder: string; onPlace: (id: PlaceId) => void }) {
  const byId = new Map((homes?.areas ?? []).map((a) => [a.id, a]));
  const chain: NoteArea[] = [];
  for (let a = byId.get(folder); a && chain.length < 20; a = a.parent_id ? byId.get(a.parent_id) : undefined) chain.unshift(a);
  return (
    <nav className="folder-trail" aria-label="Folder path">
      <button onClick={() => onPlace("home:area")}>{homeName(homes, "area")}</button>
      {chain.map((a) => (
        <Fragment key={a.id}>
          <ChevronRight aria-hidden />
          {a.id === folder ? <span aria-current="page">{a.name}</span> : <button onClick={() => onPlace(`area:${a.id}`)}>{a.name}</button>}
        </Fragment>
      ))}
    </nav>
  );
}

/** The folders inside the open one, before its notes. A click opens one; notes can be dropped on it. */
export function FolderList({ homes, folders, onPlace }: { homes: Homes | undefined; folders: NoteArea[]; onPlace: (id: PlaceId) => void }) {
  const qc = useQueryClient();
  const [over, setOver] = useState<string | null>(null);
  const rows = areaRows(homes?.areas ?? []);
  return (
    <ul className="folder-list" aria-label="Folders in here">
      {folders.map((f) => {
        const row = rows.find((r) => r.id === f.id);
        return (
          <li key={f.id}>
            <button
              className={cx(over === f.id && "drop-over")}
              onClick={() => onPlace(`area:${f.id}`)}
              onDragOver={(e) => {
                if (!e.dataTransfer.types.includes(NOTES_MIME)) return;
                e.preventDefault();
                e.dataTransfer.dropEffect = "move";
                setOver(f.id);
              }}
              onDragLeave={() => setOver(null)}
              onDrop={(e) => {
                e.preventDefault();
                setOver(null);
                const ids = droppedNotes(e);
                if (ids.length) void moveNotes(ids, { home: "area", area_id: f.id }, row?.path.join(" › ") ?? f.name, undefined, qc);
              }}
            >
              <Folder aria-hidden />
              <span className="folder-name">{f.name}</span>
              <span className="faint">{countNotes(row?.total ?? f.count)}</span>
              <ChevronRight aria-hidden />
            </button>
          </li>
        );
      })}
    </ul>
  );
}
