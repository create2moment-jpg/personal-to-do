import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { toast } from "sonner";
import { api } from "../../lib/api";
import { errorText } from "../../lib/errors";
import { type AreaRow, areaRows, destinations, type Homes, homesApi } from "../../lib/noteHomes";
import { ConfirmDialog } from "../ConfirmDialog";
import { refreshHomes, sayInbox } from "./moves";
import { tryUndo } from "../../lib/tryUndo";

/** Delete a folder: its notes always go somewhere, and the owner says where. Undo brings back folders and notes. */
export function AreaDelete({ area, homes, onClose, onDeleted }: { area: AreaRow; homes: Homes | undefined; onClose: () => void; onDeleted: () => void }) {
  const qc = useQueryClient();
  const rows = areaRows(homes?.areas ?? []);
  const gone = new Set([area.id]);
  for (const r of rows.slice(rows.findIndex((x) => x.id === area.id) + 1)) {
    if (r.depth <= area.depth) break;
    gone.add(r.id);
  }
  const options = homes ? destinations(homes).filter((d) => !(d.to.area_id && gone.has(d.to.area_id))) : [];
  const above = options.find((d) => d.to.area_id && d.to.area_id === area.parent_id);
  const [to, setTo] = useState(above?.id ?? "home:inbox");
  const target = options.find((d) => d.id === to);
  const n = area.total;
  const folders = gone.size - 1;
  const { data: all } = useQuery({ queryKey: ["boards"], queryFn: api.boards, staleTime: 0 });
  const boards = all?.filter((b) => !b.is_template && b.area_id && gone.has(b.area_id)).length ?? 0;

  const refresh = () => {
    refreshHomes(qc);
    void qc.invalidateQueries({ queryKey: ["note"] });
  };
  const run = async () => {
    onClose();
    try {
      const done = await homesApi.deleteArea(area.id, target?.to ?? null);
      onDeleted();
      refresh();
      toast(`Deleted “${area.name}”`, {
        description: done.moved ? `${done.moved} note${done.moved === 1 ? " is" : "s are"} now in ${target?.path ?? "the Inbox"}.` : undefined,
        duration: 12_000,
        action: { label: "Undo", onClick: () => tryUndo(() => homesApi.restoreAreas(done).then((back) => (refresh(), sayInbox(back.inbox.length)))) },
      });
    } catch (e) {
      toast.error(errorText(e));
    }
  };

  return (
    <ConfirmDialog open title={`Delete “${area.name}”?`} confirmLabel={n ? "Move notes and delete" : "Delete"} onClose={onClose} onConfirm={() => void run()}>
      {folders > 0 && (
        <span>
          Its {folders === 1 ? "sub-folder goes" : `${folders} sub-folders go`} too.
        </span>
      )}
      {n > 0 ? (
        <label className="wg-field">
          <span>
            {n === 1 ? "One note lives" : `${n} notes live`} here. No note is deleted. Move {n === 1 ? "it" : "them"} to:
          </span>
          <select className="select wg-select" value={to} onChange={(e) => setTo(e.target.value)}>
            {options.map((d) => (
              <option key={d.id} value={d.id}>
                {d.path}
              </option>
            ))}
          </select>
        </label>
      ) : (
        <span>No notes live here.</span>
      )}
      {boards > 0 && <span>{boards === 1 ? "One board filed here is kept" : `${boards} boards filed here are kept`} in Boards, without a folder. Undo files {boards === 1 ? "it" : "them"} here again.</span>}
    </ConfirmDialog>
  );
}
