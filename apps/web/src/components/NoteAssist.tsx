import type { Editor } from "@tiptap/react";
import { AlertTriangle, Loader2, Wand2 } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import { api } from "../lib/api";
import { wordDiff } from "../lib/util";
import { Dialog } from "./primitives";

const STYLES: [string, string][] = [
  ["clearer", "Clearer"],
  ["shorter", "Shorter"],
  ["structure", "Add structure"],
  ["grammar", "Fix grammar"],
  ["professional", "More professional"],
];

interface Result {
  original: string;
  text: string;
  style: string;
  model: string;
  new_numbers: string[];
  range: { from: number; to: number } | null; // null = whole note
}

const markdownOf = (editor: Editor) => (editor.storage as { markdown: { getMarkdown: () => string } }).markdown.getMarkdown();

/**
 * Writing assistant for a note: rewrites the selection (or the whole note) with the
 * local model, shows a word-level diff, and applies it only when you accept.
 * Accepting first saves a version, so the previous text is always in History.
 */
export function NoteAssist({ editor, enabled, saveVersion }: { editor: Editor; enabled: boolean; saveVersion: () => Promise<boolean> }) {
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  const [result, setResult] = useState<Result | null>(null);
  // The passage being rewritten, kept in step with whatever is typed while the model works (mapped through every change).
  const anchor = useRef<{ from: number; to: number } | null>(null);
  const tracking = busy !== null || result !== null;
  useEffect(() => {
    if (!tracking) return;
    const follow = ({ transaction }: { transaction: { docChanged: boolean; mapping: { map: (pos: number, assoc?: number) => number } } }) => {
      const a = anchor.current;
      if (a && transaction.docChanged) anchor.current = { from: transaction.mapping.map(a.from, 1), to: transaction.mapping.map(a.to, -1) };
    };
    editor.on("transaction", follow);
    return () => void editor.off("transaction", follow);
  }, [editor, tracking]);

  const run = async (style: string) => {
    setOpen(false);
    const { from, to, empty } = editor.state.selection;
    const range = empty ? null : { from, to };
    const text = range ? editor.state.doc.textBetween(from, to, "\n\n") : markdownOf(editor);
    if (!text.trim()) return toast("Write something first, or select a passage");
    anchor.current = range;
    setBusy(style);
    try {
      const r = await api.rewriteNote(text, style);
      if (r.text.trim() === text.trim()) toast("Nothing to change — it already reads well");
      else setResult({ ...r, original: text, range });
    } catch (e) {
      toast.error((e as Error).message);
    } finally {
      setBusy(null);
    }
  };

  /** The text now at the anchor, or null when what was selected is no longer there exactly as it was. */
  const unchanged = (r: Result) => {
    if (!r.range) return markdownOf(editor) === r.original;
    const a = anchor.current;
    return !!a && a.from < a.to && editor.state.doc.textBetween(a.from, a.to, "\n\n") === r.original;
  };

  const accept = async () => {
    if (!result) return;
    if (!(await saveVersion())) return void toast.error("Couldn’t save a version first, so nothing was changed. Try again in a moment.");
    // checked after the wait above and applied right away: never splice into a place that moved or changed
    if (!unchanged(result)) {
      toast.error("The text you selected changed while the rewrite was working, so nothing was replaced.", { description: "Select the passage again and run Improve once more." });
      return setResult(null);
    }
    const a = anchor.current;
    if (result.range && a) editor.chain().focus().insertContentAt({ from: a.from, to: a.to }, result.text).run();
    else editor.chain().focus().setContent(result.text, true).run();
    toast.success("Applied — the previous text is in History");
    setResult(null);
  };

  return (
    <div className="note-assist">
      <button className="btn sm ghost" disabled={!enabled || !!busy} title={enabled ? "Improve the selection, or the whole note" : "Turn on Local AI in Settings"} aria-expanded={open} onClick={() => setOpen((o) => !o)}>
        {busy ? <Loader2 className="spin" /> : <Wand2 />} Improve
      </button>
      {open && (
        <div className="note-assist-menu" role="menu" aria-label="Improve with AI">
          <div className="section-label">{editor.state.selection.empty ? "Whole note" : "Selected text"}</div>
          {STYLES.map(([k, l]) => (
            <button key={k} role="menuitem" className="menu-item" onClick={() => void run(k)}>
              {l}
            </button>
          ))}
        </div>
      )}
      <Dialog open={!!result} onClose={() => setResult(null)} label="Review the rewrite" width={900}>
        {result && (
          <div className="rewrite-review">
            <h3>Review the rewrite · {STYLES.find(([k]) => k === result.style)?.[1]}</h3>
            {result.new_numbers.length > 0 && (
              <div className="alert-strip" style={{ margin: "0 0 10px" }}>
                <AlertTriangle /> The rewrite contains numbers that weren’t in your text ({result.new_numbers.join(", ")}). Check before accepting.
              </div>
            )}
            <div className="compare">
              <section>
                <div className="section-label">Your text · removed words struck through</div>
                <pre>
                  {wordDiff(result.original, result.text).map((p, i) =>
                    p.kind === "add" ? null : (
                      <span key={i} className={p.kind === "del" ? "diff-del" : undefined}>
                        {p.text}
                      </span>
                    ),
                  )}
                </pre>
              </section>
              <section>
                <div className="section-label">Suggestion · changes highlighted</div>
                <pre>
                  {wordDiff(result.original, result.text).map((p, i) =>
                    p.kind === "del" ? null : (
                      <span key={i} className={p.kind === "add" ? "diff-add" : undefined}>
                        {p.text}
                      </span>
                    ),
                  )}
                </pre>
              </section>
            </div>
            <div className="lc-foot">
              <span className="faint" style={{ fontSize: "0.857rem" }}>
                {result.model} · accepting saves a version first
              </span>
              <button className="btn ghost" onClick={() => setResult(null)}>
                Discard
              </button>
              <button className="btn primary" onClick={() => void accept()}>
                Accept
              </button>
            </div>
          </div>
        )}
      </Dialog>
    </div>
  );
}
