import { useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { toast } from "sonner";
import { api, type ImportReport } from "../lib/api";
import { Dialog } from "./primitives";

type Newer = "keep" | "copy" | "overwrite";

const names = (xs: string[]) => (xs.length > 6 ? `${xs.slice(0, 6).join(", ")} and ${xs.length - 6} more` : xs.join(", "));

/**
 * A vault import never starts blind: the file is read once without writing anything and the result is shown
 * (new / updated / kept because edited here after the export / conflicts); only "Import" writes.
 */
export function ImportReview({ file, report, onClose }: { file: File | null; report: ImportReport | null; onClose: () => void }) {
  const qc = useQueryClient();
  const [newer, setNewer] = useState<Newer>("keep");
  const [busy, setBusy] = useState(false);
  const [preview, setPreview] = useState<ImportReport | null>(null);
  const [done, setDone] = useState<ImportReport | null>(null); // imported: what became of values stays to be read
  const shown = preview ?? report;
  if (!file || !report || !shown) return null;
  const blocked = report.kept_local.length + report.conflicts.length; // from the first look: the choice stays after it changes what is listed

  const choose = async (v: Newer) => {
    setNewer(v);
    try {
      setPreview(await api.importNotes(file, { dryRun: true, newer: v }));
    } catch (e) {
      toast.error((e as Error).message);
    }
  };
  const run = async () => {
    setBusy(true);
    try {
      const r = await api.importNotes(file, { newer });
      for (const k of ["notes", "note-titles", "note-graph", "note-connections", "note", "projects"]) void qc.invalidateQueries({ queryKey: [k] });
      toast.success(`Imported ${r.created.length} new, updated ${r.updated.length}${r.kept_local.length ? `, kept ${r.kept_local.length} edited here` : ""}`, {
        description: [r.errors.length ? `${r.errors.length} could not be read` : "", r.attachments_imported ? `${r.attachments_imported} picture${r.attachments_imported === 1 ? "" : "s"} imported` : ""].filter(Boolean).join(" · ") || undefined,
      });
      if (r.values.length) setDone(r);
      else onClose();
    } catch (e) {
      toast.error((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  if (done) {
    const close = () => {
      setDone(null);
      onClose();
    };
    return (
      <Dialog open onClose={close} label="Review the import" width={620}>
        <div className="import-review">
          <h3>Imported · {file.name}</h3>
          <ValueLines lines={done.values} />
          <div className="lc-foot">
            <button className="btn primary" onClick={close}>
              Close
            </button>
          </div>
        </div>
      </Dialog>
    );
  }
  const rows: [string, string[], string][] = [
    ["New notes", shown.created, "will be created"],
    ["New places", shown.places, "made for the notes that live there"],
    ["Updated", shown.updated, "the file is newer than your note (history is kept)"],
    ["Kept as they are", shown.kept_local, "edited here after the file was exported"],
    ["Need a decision", shown.conflicts, "different on both sides and the file has no date"],
    ["Same as here", shown.skipped, "nothing to do"],
    ["Renamed", shown.renamed, "the title was already taken"],
    ["Could not read", shown.errors, ""],
  ];
  return (
    <Dialog open onClose={onClose} label="Review the import" width={620}>
      <div className="import-review">
        <h3>Review the import · {file.name}</h3>
        <p className="faint" style={{ marginTop: 0 }}>
          Nothing has been written yet. {shown.attachments_imported ? `${shown.attachments_imported} picture${shown.attachments_imported === 1 ? "" : "s"} will be stored with the notes that use them. ` : ""}
          {shown.attachments_skipped ? `${shown.attachments_skipped} other file${shown.attachments_skipped === 1 ? " is" : "s are"} not imported.` : ""}
        </p>
        <dl className="import-summary">
          {rows
            .filter(([, xs]) => xs.length)
            .map(([label, xs, why]) => (
              <div key={label}>
                <dt>
                  {label} <span className="chip">{xs.length}</span>
                </dt>
                <dd>
                  {names(xs)}
                  {why && <span className="faint"> — {why}</span>}
                </dd>
              </div>
            ))}
        </dl>
        <ValueLines lines={shown.values} />
        {(blocked > 0 || report.values.length > 0) && (
          <label className="import-newer">
            {blocked > 0 ? `For the ${blocked} note${blocked === 1 ? "" : "s"} you edited here:` : "Where a value differs from yours:"}
            <select className="select" value={newer} onChange={(e) => void choose(e.target.value as Newer)}>
              <option value="keep">Keep mine (skip the file)</option>
              {blocked > 0 && <option value="copy">Import the file as a copy “… (from vault)”</option>}
              <option value="overwrite">Overwrite with the file (old text stays in History)</option>
            </select>
            {report.values.length > 0 && <span className="faint">“Overwrite” takes the file’s values for notes exported from here. Values have no history.</span>}
          </label>
        )}
        <div className="lc-foot">
          <button className="btn ghost" onClick={onClose}>
            Cancel
          </button>
          <button className="btn primary" disabled={busy} onClick={() => void run()}>
            Import
          </button>
        </div>
      </div>
    </Dialog>
  );
}

/** One line for each value the file and a note do not agree on. */
function ValueLines({ lines }: { lines: string[] }) {
  if (!lines.length) return null;
  return (
    <div className="import-values">
      <strong>
        Property values <span className="chip">{lines.length}</span>
      </strong>
      <ul>
        {lines.map((line, i) => (
          <li key={i}>{line}</li>
        ))}
      </ul>
    </div>
  );
}
