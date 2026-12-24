/** Settings → Backup & Data: where the space goes, and removing pictures and files that nothing uses any more.
 *  Nothing is looked for until asked, nothing is ticked, and nothing is ever removed by itself. */
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { HardDrive, Lock } from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";
import { api } from "../lib/api";
import type { LookOut, StoredIn, UnusedOut } from "../lib/api.gen";
import { openApiFile, useSignedUrl } from "../lib/bind";
import { errorText } from "../lib/errors";
import { ensureUnlocked } from "../lib/lock";
import { saveAllWindows } from "../lib/saveTabs";
import { ConfirmDialog } from "./ConfirmDialog";
import "../styles/free-space.css";

const size = (b: number) => (b >= 1_048_576 ? `${(b / 1_048_576).toFixed(1)} MB` : `${b ? Math.max(1, Math.round(b / 1024)) : 0} KB`);
const things = (n: number) => `${n} ${n === 1 ? "file" : "files"}`;
const idOf = (i: StoredIn) => `${i.folder}/${i.sealed ? "locked/" : ""}${i.name}`;
const isPicture = (i: StoredIn) => !i.sealed && /\.(png|jpg|gif|webp)$/.test(i.name);
const fileUrl = (i: StoredIn) => `/api/${i.folder === "boards" ? "boards" : "notes"}/files/${i.name}`;
const added = (i: UnusedOut) => new Date(i.added).toLocaleDateString([], { day: "numeric", month: "short", year: "numeric" });
const SHOWN = 60;

function Preview({ item }: { item: UnusedOut }) {
  const src = useSignedUrl(isPicture(item) ? fileUrl(item) : undefined);
  if (isPicture(item)) return <img src={src} alt={`Unused picture added ${added(item)}`} loading="lazy" />;
  return <span className="unused-kind">{item.sealed ? <Lock size={18} aria-label="Encrypted" /> : item.name.split(".").pop()}</span>;
}

export function FreeSpace() {
  const qc = useQueryClient();
  const space = useQuery({ queryKey: ["storage"], queryFn: api.storage, staleTime: 0 });
  const [look, setLook] = useState<LookOut | null>(null);
  const [ticked, setTicked] = useState<Set<string>>(new Set());
  const [shown, setShown] = useState(SHOWN);
  const [busy, setBusy] = useState(false);
  const [asking, setAsking] = useState(false);
  const [said, setSaid] = useState<string | null>(null);
  const [kept, setKept] = useState<string[]>([]);

  const saved = async () => {
    // what any window still holds counts as a use once it is stored
    const unsaved = await saveAllWindows();
    if (unsaved) setSaid(`Not everything is saved yet: ${unsaved}. Save it first.`);
    return !unsaved;
  };
  const find = async () => {
    setBusy(true);
    setSaid(null);
    try {
      if (!(await saved())) return;
      const found = await api.unusedFiles();
      setLook(found);
      // what is no longer on the list is no longer ticked; nothing new gets ticked
      setTicked((t) => new Set(found.items.map(idOf).filter((i) => t.has(i))));
    } catch (e) {
      setSaid(errorText(e));
    } finally {
      setBusy(false);
    }
  };
  const unlock = async () => {
    if (await ensureUnlocked("Unlock to see what locked notes and boards use")) await find();
  };
  const chosen = look?.items.filter((i) => ticked.has(idOf(i))) ?? [];
  const bytes = (list: UnusedOut[]) => list.reduce((sum, i) => sum + i.size, 0);
  const remove = async () => {
    setBusy(true);
    setKept([]);
    try {
      if (!(await saved())) return;
      const r = await api.removeUnused(chosen.map(({ folder, name, sealed }) => ({ folder, name, sealed })));
      toast.success(`Removed ${things(r.removed)}, ${size(r.bytes)}`);
      setKept(r.kept.map((k) => (k.why.length ? k.why.join(", ") : "it is in use again")));
      await find();
      void qc.invalidateQueries({ queryKey: ["storage"] });
    } catch (e) {
      setSaid(errorText(e));
    } finally {
      setBusy(false);
      setAsking(false);
    }
  };
  const d = space.data;
  const lines: [string, number, string?][] = d
    ? [
        ["Database", d.database],
        ["Of that, earlier versions of boards", d.board_versions],
        ["Pictures", d.pictures],
        ["Files kept with notes", d.files],
        ["Encrypted pictures and files", d.encrypted],
        ["Imported documents", d.documents],
        [`Backups (${d.backup_count})`, d.backups],
      ]
    : [];
  return (
    <section className="card settings-section" aria-label="Free up space">
      <h3 style={{ display: "flex", gap: 8, alignItems: "center" }}>
        <HardDrive size={16} /> Free up space
      </h3>
      {space.error ? (
        <p>Could not be read: {errorText(space.error)}</p>
      ) : (
        <dl className="space-lines" data-testid="space-lines">
          {lines.map(([what, n]) => (
            <div key={what}>
              <dt>{what}</dt>
              <dd>{size(n)}</dd>
            </div>
          ))}
        </dl>
      )}
      <p className="muted small">Backups are not removed here. Pictures and files stay until you remove them, also when the note or board that had them is gone.</p>
      <button type="button" className="btn" disabled={busy} onClick={() => void find()}>
        {busy && !asking ? "Looking…" : look ? "Look again" : "Look for unused pictures and files"}
      </button>
      {said && <p role="alert">{said}</p>}
      {look?.closed && (
        <div className="unused-closed">
          <p>Something is locked, and only with the lock open can it be said what is unused.</p>
          <button type="button" className="btn" onClick={() => void unlock()}>
            <Lock size={14} /> Unlock and look
          </button>
        </div>
      )}
      {kept.length > 0 && (
        <div role="status" className="unused-kept">
          <p>{things(kept.length)} stayed, being used again:</p>
          <ul>
            {kept.slice(0, 10).map((why, i) => (
              <li key={i}>{why}</li>
            ))}
          </ul>
        </div>
      )}
      {look?.unreadable && (
        <p data-testid="unused-unreadable" role="status">
          Something locked cannot be read, so nothing is listed: a file it uses could be among them.
        </p>
      )}
      {look && !look.closed && !look.unreadable && (
        <>
          <p data-testid="unused-count" role="status">
            {look.items.length ? `${things(look.items.length)} that nothing uses, ${size(bytes(look.items))}.` : look.waiting ? "Nothing can be removed yet." : "Nothing to remove: everything stored is in use."}
            {" Only files found unused by two looks, at least a day apart, are listed."}
            {look.waiting > 0 && ` ${things(look.waiting)} more can be removed from tomorrow, when looked at again within two days.`}
            {look.unknown > 0 && ` ${things(look.unknown)} are encrypted and can only be looked at with the lock open.`}
          </p>
          {look.items.length > 0 && (
            <>
              <ul className="unused-grid">
                {look.items.slice(0, shown).map((item) => {
                  const id = idOf(item);
                  return (
                    <li key={id} className={ticked.has(id) ? "on" : undefined}>
                      <label>
                        <input
                          type="checkbox"
                          checked={ticked.has(id)}
                          aria-label={`${item.sealed ? "Encrypted file" : isPicture(item) ? "Picture" : "File"} added ${added(item)}, ${size(item.size)}`}
                          onChange={(e) => setTicked((t) => new Set(e.target.checked ? [...t, id] : [...t].filter((x) => x !== id)))}
                        />
                        <Preview item={item} />
                        <span className="small">
                          {size(item.size)} · {added(item)}
                        </span>
                      </label>
                      {!item.sealed && !isPicture(item) && (
                        <button type="button" className="btn sm ghost" onClick={() => void openApiFile(fileUrl(item), { download: item.name })}>
                          Save a copy
                        </button>
                      )}
                    </li>
                  );
                })}
              </ul>
              {look.items.length > shown && (
                <button type="button" className="btn ghost" onClick={() => setShown(shown + SHOWN * 4)}>
                  Show more ({look.items.length - shown} more)
                </button>
              )}
              <div className="unused-foot">
                <button type="button" className="btn ghost" onClick={() => setTicked(ticked.size ? new Set() : new Set(look.items.map(idOf)))}>
                  {ticked.size ? "Untick all" : `Tick all ${look.items.length}`}
                </button>
                <button type="button" className="btn danger" disabled={!chosen.length || busy} onClick={() => setAsking(true)}>
                  {chosen.length ? `Remove ${things(chosen.length)}…` : "Remove…"}
                </button>
              </div>
            </>
          )}
        </>
      )}
      <ConfirmDialog open={asking} title={`Remove ${things(chosen.length)} for good?`} confirmLabel="Remove for good" danger busy={busy} onClose={() => setAsking(false)} onConfirm={remove}>
        <p style={{ margin: 0 }}>
          {size(bytes(chosen))}. They cannot be brought back, also not by Undo. Backups made before still have them. Anything used again meanwhile stays.
        </p>
      </ConfirmDialog>
    </section>
  );
}
