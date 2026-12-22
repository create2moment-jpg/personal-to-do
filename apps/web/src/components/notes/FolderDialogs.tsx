import { useState } from "react";
import { type AreaRow, type Destination, destinations, type Homes, type Placement, placeTitle } from "../../lib/noteHomes";
import { countFolders, countNotes, folderPlaces, inside, type Spot, whyNotInto, whyNotMerge } from "../../lib/noteTree";
import { ConfirmDialog } from "../ConfirmDialog";
import { Dialog } from "../primitives";
import { MoveDialog } from "./MoveDialog";

/** What is being asked about a folder (or, for "all", also about a project or the Inbox). */
export type FolderJob =
  | { kind: "move" | "merge" | "project"; area: AreaRow }
  | { kind: "same"; area: AreaRow; spot: Spot; twin: AreaRow }
  | { kind: "all"; from: Placement; id: string; count: number; area?: AreaRow };

export interface FolderActions {
  move: (a: AreaRow, to: Spot) => void;
  settle: (a: AreaRow, to: Spot, how: "merge" | "keep") => void;
  merge: (a: AreaRow, into: string) => void;
  toProject: (a: AreaRow) => void;
  moveAll: (from: Placement, d: Destination, subFolders: boolean) => void;
}

export function FolderDialogs({ job, homes, act, onClose }: { job: FolderJob | null; homes: Homes | undefined; act: FolderActions; onClose: () => void }) {
  if (!job || !homes) return null;
  if (job.kind === "all") return <MoveAll job={job} homes={homes} act={act} onClose={onClose} />;
  const a = job.area;
  if (job.kind === "move")
    return (
      <MoveDialog
        open
        title={`Move “${a.name}” to`}
        canCreate={false}
        currentId={a.parent_id ? `area:${a.parent_id}` : "home:area"}
        places={(h) => folderPlaces(h, a.id, true)}
        refuse={(d) => whyNotInto(homes.areas, a.id, d.to.area_id ?? null)}
        onClose={onClose}
        onPick={(d) => act.move(a, { parent_id: d.to.area_id ?? null, before: null })}
      />
    );
  if (job.kind === "merge")
    return <MoveDialog open title={`Merge “${a.name}” into`} canCreate={false} places={(h) => folderPlaces(h, a.id, false)} refuse={(d) => whyNotMerge(homes.areas, a.id, d.to.area_id!)} onClose={onClose} onPick={(d) => act.merge(a, d.to.area_id!)} />;
  const folders = inside(homes.areas, a.id).size - 1;
  if (job.kind !== "same")
    return (
      <ConfirmDialog
        open
        title={`Turn “${a.name}” into a project?`}
        confirmLabel="Turn into a project"
        onClose={onClose}
        onConfirm={() => {
          onClose();
          act.toProject(a);
        }}
      >
        <span>
          A project has no sub-folders: {a.total === 1 ? "the one note" : `all ${a.total} notes`} of “{a.name}” and its {countFolders(folders)} will be together in the project. You can undo it.
        </span>
      </ConfirmDialog>
    );
  const settle = (how: "merge" | "keep") => {
    onClose();
    act.settle(a, job.spot, how);
  };
  const title = `“${job.twin.name}” already exists ${job.spot.parent_id ? `in “${placeTitle(`area:${job.spot.parent_id}`, homes)}”` : "at the top"}`;
  return (
    <Dialog open onClose={onClose} label={title} width={480}>
      <div className="wg-dialog">
        <h3>{title}</h3>
        <div className="wg-dialog-body">
          <span>
            Merge: {countNotes(a.total)}
            {folders > 0 && ` and ${countFolders(folders)}`} move into the folder that is there. Keep both: the one you move gets a number after its name.
          </span>
        </div>
        <div className="wg-dialog-foot folder-choice">
          <button type="button" className="btn ghost" onClick={onClose}>
            Cancel
          </button>
          <button type="button" className="btn" onClick={() => settle("keep")}>
            Keep both
          </button>
          <button type="button" className="btn primary" onClick={() => settle("merge")}>
            Merge
          </button>
        </div>
      </div>
    </Dialog>
  );
}

/** "Move everything in here to…": the number of notes is in the title, and changes with the sub-folders. */
function MoveAll({ job, homes, act, onClose }: { job: Extract<FolderJob, { kind: "all" }>; homes: Homes; act: FolderActions; onClose: () => void }) {
  const [only, setOnly] = useState(false);
  const { area } = job;
  const n = area && only ? area.count : job.count;
  return (
    <MoveDialog
      open
      title={`Move ${n === 1 ? "1 note" : `all ${n} notes`} from “${placeTitle(job.id, homes)}” to`}
      canCreate={false}
      places={(h) => destinations(h).filter((d) => d.id !== job.id)}
      refuse={(d) => (area && !only && d.to.area_id ? whyNotMerge(homes.areas, area.id, d.to.area_id)?.replace("merged", "moved") ?? null : null)}
      extra={
        area?.hasChildren && (
          <label className="view-check move-only">
            <input type="checkbox" checked={only} disabled={!area.count} onChange={(e) => setOnly(e.target.checked)} />
            <span>
              Only the notes, not the sub-folders{" "}
              <span className="faint">{area.count ? (only ? "The sub-folders stay as they are." : "Into another folder, the sub-folders move too; elsewhere, only their notes.") : "All notes are in sub-folders."}</span>
            </span>
          </label>
        )
      }
      onClose={onClose}
      onPick={(d) => act.moveAll(job.from, d, !only)}
    />
  );
}
