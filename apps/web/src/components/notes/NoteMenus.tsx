import { useQueryClient } from "@tanstack/react-query";
import { FolderSync, LayoutTemplate } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import { api, type ImportReport } from "../../lib/api";
import { apiFetch } from "../../lib/bind";
import { useNotes } from "../../lib/queries";
import { useUi } from "../../lib/ui-store";
import { ImportReview } from "../noteImport";

/** New note from one of the templates (notes of the kind Template). */
export function TemplateMenu() {
  const ui = useUi();
  const qc = useQueryClient();
  const [open, setOpen] = useState(false);
  const { data: templates = [] } = useNotes("template");
  return (
    <span style={{ position: "relative" }}>
      <button className="btn sm ghost" aria-expanded={open} aria-label="New note from a template" title="New note from a template" onClick={() => setOpen((o) => !o)}>
        <LayoutTemplate />
      </button>
      {open && (
        <div className="menu-pop" role="menu" aria-label="Templates" onMouseLeave={() => setOpen(false)}>
          {templates.map((t) => (
            <button
              key={t.id}
              role="menuitem"
              onClick={async () => {
                setOpen(false);
                const name = prompt("Title for the new note", `${t.title.replace(/\s*template$/i, "")} ${new Date().toISOString().slice(0, 10)}`.trim());
                if (name === null) return;
                const n = await api.noteFromTemplate(t.id, name);
                void qc.invalidateQueries({ queryKey: ["notes"] });
                ui.navigate("notes", n.id);
              }}
            >
              {t.title}
            </button>
          ))}
          {templates.length === 0 && (
            <div className="faint" style={{ padding: "6px 8px", fontSize: "0.82rem", maxWidth: 230 }}>
              No templates yet. Set a note’s kind to <b>Template</b>; use {"{{date}}"}, {"{{weekday}}"}, {"{{title}}"} inside.
            </div>
          )}
        </div>
      )}
    </span>
  );
}

/** Export all notes as an Obsidian-compatible vault, or import one (.zip or .md). */
export function VaultMenu() {
  const [open, setOpen] = useState(false);
  const [review, setReview] = useState<{ file: File; report: ImportReport } | null>(null);
  const file = useRef<HTMLInputElement>(null);
  useEffect(() => {
    const go = () => file.current?.click();
    window.addEventListener("ppos-notes-import", go);
    return () => window.removeEventListener("ppos-notes-import", go);
  }, []);
  return (
    <span style={{ position: "relative" }}>
      <button className="btn sm ghost" aria-expanded={open} aria-label="Markdown vault" title="Export or import Markdown (Obsidian vault)" onClick={() => setOpen((o) => !o)}>
        <FolderSync />
      </button>
      <input
        ref={file}
        type="file"
        hidden
        accept=".zip,.md,application/zip,text/markdown"
        aria-label="Import Markdown notes"
        onChange={async (e) => {
          const f = e.target.files?.[0];
          e.target.value = "";
          if (!f) return;
          try {
            setReview({ file: f, report: await api.importNotes(f, { dryRun: true }) }); // read only: nothing is written until the person confirms
          } catch (err) {
            toast.error((err as Error).message);
          }
        }}
      />
      <ImportReview key={review ? `${review.file.name}|${review.file.size}|${review.file.lastModified}` : "none"} file={review?.file ?? null} report={review?.report ?? null} onClose={() => setReview(null)} />
      {open && (
        <div className="menu-pop" role="menu" aria-label="Markdown vault" onMouseLeave={() => setOpen(false)}>
          <button
            role="menuitem"
            onClick={async () => {
              setOpen(false);
              try {
                const r = await apiFetch("/api/notes/export.zip");
                if (!r.ok) throw new Error(`The export failed (${r.status}).`);
                const skipped = Number(r.headers.get("X-Locked-Notes-Skipped") ?? 0);
                const url = URL.createObjectURL(await r.blob());
                const a = document.createElement("a");
                a.href = url;
                a.download = "personal-os-notes.zip";
                a.click();
                setTimeout(() => URL.revokeObjectURL(url), 10_000);
                const limit = r.headers.get("X-Import-Limit");
                if (limit) toast.warning("Not all of this export can be imported in one go", { description: limit, duration: Infinity, closeButton: true });
                if (skipped > 0)
                  toast.warning(`${skipped} locked note${skipped === 1 ? " was" : "s were"} left out of the export`, { description: "Locked notes stay encrypted here. Remove their lock first to include them.", duration: 12_000 });
              } catch (err) {
                toast.error((err as Error).message);
              }
            }}
          >
            Export all notes (.zip, opens in Obsidian)
          </button>
          <button role="menuitem" onClick={() => { setOpen(false); file.current?.click(); }}>
            Import a vault (.zip) or .md file…
          </button>
        </div>
      )}
    </span>
  );
}
