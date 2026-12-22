import { Copy, Eye, EyeOff, Undo2 } from "lucide-react";
import { useState } from "react";
import { useVault, vault, type EntryDetail } from "../../lib/vault";
import { failed, KINDS } from "./VaultEntry";

const date = (iso: string) => new Date(iso).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" });

/** What was replaced and when. A value is fetched only when it is asked for, one at a time. */
export function VaultHistory({ entry }: { entry: EntryDetail }) {
  const { shown } = useVault();
  const [open, setOpen] = useState(false);
  const label = (r: { what: string; name: string }) =>
    r.name || { title: "Title", username: "User name", secret: KINDS[entry.kind].secret, url: "Web address", notes: "Notes" }[r.what] || "Field";
  const newest = [...entry.old].reverse();
  if (newest.length === 0) return null;
  return (
    <details className="vt-history" open={open} onToggle={(e) => setOpen(e.currentTarget.open)}>
      <summary>
        History <span className="faint">{newest.length === 1 ? "1 change" : `${newest.length} changes`}</span>
      </summary>
      <ol>
        {newest.map((o) => (
          <li key={o.revision}>
            <div className="vt-history-date">Replaced {date(o.replaced_at)}</div>
            {o.replaced.length === 0 && <div className="faint">Something was added; nothing was replaced.</div>}
            {o.replaced.map((r) => {
              const on = shown?.id === entry.id && shown.what === r.what && shown.revision === o.revision;
              const name = `old ${label(r).toLowerCase()}`;
              return (
                <div className="vt-old" key={r.what} role="group" aria-label={`${label(r)}, replaced ${date(o.replaced_at)}`}>
                  <span className="vt-row-label">{label(r)}</span>
                  <span className={on ? "vt-shown vt-mono" : "vt-dots"} data-testid={on ? "vault-shown" : undefined} translate="no">
                    {on ? shown!.value : "••••••••"}
                  </span>
                  <span className="vt-row-actions">
                    <button type="button" className="btn icon ghost sm" aria-label={on ? `Hide ${name}` : `Show ${name}`} title={on ? "Hide" : "Show"} onClick={() => (on ? vault.hide() : void vault.show(entry.id, r.what, o.revision).catch(failed))}>
                      {on ? <EyeOff /> : <Eye />}
                    </button>
                    <button type="button" className="btn icon ghost sm" aria-label={`Copy ${name}`} title="Copy without showing" onClick={() => void vault.copy(entry.id, r.what, `Old ${label(r).toLowerCase()}`, o.revision).catch(failed)}>
                      <Copy />
                    </button>
                    <button type="button" className="btn icon ghost sm" aria-label={`Use ${name} again`} title="Put it back into the form" onClick={() => void vault.useOld(entry.id, r.what, o.revision).catch(failed)}>
                      <Undo2 />
                    </button>
                  </span>
                </div>
              );
            })}
          </li>
        ))}
      </ol>
    </details>
  );
}
