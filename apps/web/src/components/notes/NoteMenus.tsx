import { useQueryClient } from "@tanstack/react-query";
import { FolderSync, LayoutTemplate, Plus } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import { api, type ImportReport } from "../../lib/api";
import { apiFetch } from "../../lib/bind";
import { parseBlanks, rememberValues } from "../../lib/blanks";
import { errorText } from "../../lib/errors";
import { fillOutsideCode, fillTemplate, outsideCode } from "../../lib/fillTemplate";
import { splitFrontMatter } from "../../lib/noteMarkdown";
import { useNotes, useSettings } from "../../lib/queries";
import { useUi } from "../../lib/ui-store";
import { BlankForm } from "../blanks/BlankForm";
import { ImportReview } from "../noteImport";
import { Dialog } from "../primitives";

/** New note from one of the templates (notes of the kind Template). */
export function TemplateMenu() {
  const ui = useUi();
  const qc = useQueryClient();
  const [open, setOpen] = useState(false);
  const { data: templates = [] } = useNotes("template");
  const [asking, setAsking] = useState<{ id: string; title: string; name: string; text: string; locked: boolean } | null>(null);
  const zone = useSettings().data?.timezone;

  const make = async (id: string, name: string, blanks: Record<string, string> | null = null) => {
    try {
      const n = await api.noteFromTemplate(id, name, blanks);
      void qc.invalidateQueries({ queryKey: ["notes"] });
      ui.navigate("notes", n.id);
      return n.id;
    } catch (e) {
      toast.error(errorText(e));
      return null;
    }
  };
  /** A template with blanks of its own asks for them first: until then there is no note. */
  const choose = async (id: string, title: string) => {
    const name = prompt("Title for the new note", `${title.replace(/\s*template$/i, "")} ${new Date().toISOString().slice(0, 10)}`.trim());
    if (name === null) return;
    try {
      const tpl = await api.note(id);
      const text = fillTemplate(splitFrontMatter(tpl.body).text.trim(), name.trim() || "Untitled", new Date(), zone);
      if (!tpl.sealed && parseBlanks(outsideCode(text)).length) return setAsking({ id, title, name, text, locked: !!tpl.locked });
    } catch (e) {
      return void toast.error(errorText(e));
    }
    await make(id, name);
  };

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
              onClick={() => {
                setOpen(false);
                void choose(t.id, t.title);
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
      <Dialog open={!!asking} onClose={() => setAsking(null)} label="New note from a template" width={640}>
        {asking && (
          <BlankForm
            text={outsideCode(asking.text)}
            title={asking.title}
            locked={asking.locked}
            notes={[asking.id]}
            act={{ label: "Create note", icon: <Plus />, cancel: () => setAsking(null), hint: "A blank left empty stays as written.", shown: (values) => fillOutsideCode(asking.text, values) }}
            onCopy={async (_, values) => {
              // the form stays until the note is there: after a failure what was typed is still in it
              const made = await make(asking.id, asking.name, values);
              if (!made) return false;
              if (!asking.locked) rememberValues(outsideCode(asking.text), values, [made]); // they are in that note now
              setAsking(null);
            }}
          />
        )}
      </Dialog>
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
