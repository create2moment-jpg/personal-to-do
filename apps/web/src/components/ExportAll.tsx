import { Download } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { makeExport, type Progress } from "../lib/exportAll";
import { ensureUnlocked } from "../lib/lock";
import { isoDay } from "../lib/util";
import { ConfirmDialog } from "./ConfirmDialog";
import { Group, Row, Switch } from "./settings/controls";

function save(blob: Blob, name: string) {
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 30_000);
}

// the same words as in the zip's index (packages/ppos/application/export_all.py; a test compares them)
const NOT_A_BACKUP = "This is a copy to read, not a full copy to restore from: for that, make a backup.";
const NOT_IN = [
  "passwords",
  "boards as data the app can edit (they are pictures here)",
  "earlier versions of notes, boards and prompts",
  "what is in the trash",
  "the activity history and the numbers reviews were worked out from",
  "the templates and offers of meeting series and the calendar files imported",
  "workflow schedules and runs",
  "saved note views",
  "lines still waiting on a preparation sheet",
  "words read from pictures",
  "what was taken out of documents",
  "settings and the setup of the lock",
];

/** Settings → Backup & Data: everything in one zip that can be read without the app (B-138). */
export function ExportAll() {
  const [locked, setLocked] = useState(false);
  const [asking, setAsking] = useState(false);
  const [progress, setProgress] = useState<Progress | null>(null);
  const [result, setResult] = useState<{ ok: boolean; text: string; problems?: string[] } | null>(null);
  const run = useRef<AbortController | null>(null);
  useEffect(() => () => run.current?.abort(), []); // leaving the page stops it

  const start = async (includeLocked: boolean) => {
    const stop = new AbortController();
    run.current = stop;
    setResult(null);
    setProgress({ done: 0, total: 0, what: "Starting" });
    try {
      const { zip, problems } = await makeExport({ includeLocked, onProgress: setProgress, signal: stop.signal });
      save(zip, `ppos-export-${isoDay()}.zip`);
      setResult({ ok: true, text: `Saved (${(zip.size / 1024 / 1024).toFixed(1)} MB). Unpack it and open index.html.`, problems });
    } catch (e) {
      setResult(stop.signal.aborted ? { ok: true, text: "Stopped. Nothing was saved." } : { ok: false, text: `The export failed: ${(e as Error).message}. Nothing was saved.` });
    } finally {
      run.current = null;
      setProgress(null);
    }
  };

  const ask = async () => {
    if (!locked) return void start(false);
    if (await ensureUnlocked("Unlock to put locked notes and boards into the export.")) setAsking(true);
  };

  return (
    <Group
      title="Take everything with you"
      footer={`One zip you can read without the app: notes with their pictures, boards as pictures and PDF, tasks, weeks, meetings, people, goals, reviews and how they are connected as tables, your files, and a page that lists it all. It is made only when you press the button and saved where your browser saves files; nothing is sent anywhere. ${NOT_A_BACKUP} Not in it: ${NOT_IN.join(", ")}.`}
    >
      <Row id="export-locked" label="Include locked notes and boards" help="Off: they are left out and listed by title. On: you are asked again, because anyone who has the zip can read them.">
        <Switch checked={locked} onChange={setLocked} label="Include locked notes and boards" disabled={!!progress} />
      </Row>
      <Row id="export-all" stack>
        <div className="row wrap" style={{ gap: 8 }}>
          {progress ? (
            <button type="button" className="btn" onClick={() => run.current?.abort()}>
              Cancel
            </button>
          ) : (
            <button type="button" className="btn primary" onClick={() => void ask()}>
              <Download /> Export everything
            </button>
          )}
        </div>
        {progress && (
          <div role="status" className="sx-help">
            <progress aria-label="Export progress" max={progress.total || undefined} value={progress.total ? progress.done : undefined} style={{ width: "100%" }} />
            {progress.what}
          </div>
        )}
        {result && (
          <div role={result.ok ? "status" : "alert"} className="sx-help">
            {result.text}
            {!!result.problems?.length && (
              <ul>
                {result.problems.map((p) => (
                  <li key={p}>{p}</li>
                ))}
              </ul>
            )}
          </div>
        )}
      </Row>
      <ConfirmDialog
        open={asking}
        title="The zip is readable by anyone"
        confirmLabel="Include them"
        onClose={() => setAsking(false)}
        onConfirm={() => {
          setAsking(false);
          void start(true);
        }}
      >
        Locked notes and boards go into the zip without encryption. Whoever gets the file can read them. Include them?
      </ConfirmDialog>
    </Group>
  );
}
