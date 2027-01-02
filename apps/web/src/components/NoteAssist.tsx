import { DOMParser as PMDOMParser, type Node as PMNode } from "@tiptap/pm/model";
import type { Editor } from "@tiptap/react";
import { AlertTriangle, Loader2, Wand2 } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import { api } from "../lib/api";
import { withoutFormats } from "../lib/noteFormats";
import { PROMPT_EVENT } from "../lib/promptRuns";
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
  changes?: string[];
  range: { from: number; to: number } | null; // null = whole note
  /** The selection is inside one paragraph or heading: the rewrite goes in as inline content, not as a new block. */
  inline: boolean;
  code: boolean;
}

interface MarkdownStorage {
  markdown: { getMarkdown: () => string; serializer: { serialize: (n: PMNode) => string }; parser: { parse: (md: string, o?: { inline?: boolean }) => string } };
}
const mdStorage = (editor: Editor) => (editor.storage as unknown as MarkdownStorage).markdown;
const markdownOf = (editor: Editor) => mdStorage(editor).getMarkdown();

/** The selected passage as Markdown (links, bold, code and images included), not as bare text. */
export function markdownOfRange(editor: Editor, from: number, to: number): string {
  const { doc, schema } = editor.state;
  const $from = doc.resolve(from);
  if ($from.parent.type.spec.code) return doc.textBetween(from, to, "\n"); // code is code: no Markdown around it
  const frag = doc.slice(from, to).content;
  const inline = !!frag.firstChild?.isInline;
  const top = schema.topNodeType.create(null, inline ? schema.nodes.paragraph!.create(null, frag) : frag);
  return mdStorage(editor).serializer.serialize(top).trim();
}

/** Replace a range inside one paragraph with Markdown read as inline content (no new paragraph is made). */
export function insertInline(editor: Editor, from: number, to: number, markdown: string) {
  const html = mdStorage(editor).parser.parse(markdown.replace(/\s*\n+\s*/g, " "), { inline: true });
  const dom = new DOMParser().parseFromString(html, "text/html").body; // inert: nothing in it runs or loads
  const slice = PMDOMParser.fromSchema(editor.schema).parseSlice(dom, { context: editor.state.doc.resolve(from) });
  editor.view.dispatch(editor.state.tr.replaceRange(from, to, slice).scrollIntoView());
  editor.view.focus();
}

/** `[text](url)` and `![alt](url)` addresses in a text. */
const urlsIn = (md: string) => [...md.matchAll(/\]\(<?([^)\s>]+)/g)].map((m) => m[1]!);

/** Web addresses and picture paths that were in the original but are not in the rewrite. */
export function droppedUrls(original: string, rewritten: string): string[] {
  const kept = new Set(urlsIn(rewritten));
  const bare = (md: string) => [...md.matchAll(/https?:\/\/[^\s)>\]]+/g)].map((m) => m[0]);
  const keptBare = new Set(bare(rewritten));
  return [...new Set([...urlsIn(original).filter((u) => !kept.has(u) && !keptBare.has(u)), ...bare(original).filter((u) => !keptBare.has(u) && !kept.has(u))])];
}

/**
 * Writing assistant for a note: rewrites the selection (or the whole note) with the
 * local model, shows a word-level diff, and applies it only when you accept.
 * Accepting first saves a version, so the previous text is always in History.
 */
export function NoteAssist({ editor, noteId, enabled, saveVersion }: { editor: Editor; noteId: string; enabled: boolean; saveVersion: (reason?: string) => Promise<boolean> }) {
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
    const $from = editor.state.doc.resolve(from);
    const inline = !!range && $from.parent.isTextblock && $from.sameParent(editor.state.doc.resolve(to));
    const code = !!range && !!$from.parent.type.spec.code;
    const original = range ? markdownOfRange(editor, from, to) : markdownOf(editor);
    const text = code ? original : withoutFormats(original); // the model gets the words, not the tags around them
    if (!text.trim()) return toast("Write something first, or select a passage");
    anchor.current = range;
    setBusy(style);
    try {
      const r = await api.rewriteNote(text, style, noteId);
      if (r.text.trim() === text.trim()) toast("Nothing to change — it already reads well");
      else setResult({ ...r, original, range, inline, code });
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
    return !!a && a.from < a.to && markdownOfRange(editor, a.from, a.to) === r.original;
  };

  const accept = async () => {
    if (!result) return;
    if (!(await saveVersion("before improve"))) return void toast.error("Couldn’t save a version first, so nothing was changed. Try again in a moment.");
    // checked after the wait above and applied right away: never splice into a place that moved or changed
    if (!unchanged(result)) {
      toast.error("The text you selected changed while the rewrite was working, so nothing was replaced.", { description: "Select the passage again and run Improve once more." });
      return setResult(null);
    }
    const a = anchor.current;
    if (result.range && a) {
      // parsed as Markdown, so links, bold and code come back as formatting
      if (result.inline && !result.code) insertInline(editor, a.from, a.to, result.text);
      else editor.chain().focus().insertContentAt({ from: a.from, to: a.to }, result.code ? { type: "text", text: result.text } : result.text).run();
    } else editor.chain().focus().setContent(result.text, true).run();
    toast.success("Applied — the previous text is in History");
    setResult(null);
  };

  return (
    <div className="note-assist">
      <button className="btn icon sm ghost" aria-label="Improve" disabled={!enabled || !!busy} title={enabled ? "Improve the selection, or the whole note" : "Improve: turn on Local AI in Settings"} aria-expanded={open} onClick={() => setOpen((o) => !o)}>
        {busy ? <Loader2 className="spin" /> : <Wand2 />}
      </button>
      {open && (
        <div className="note-assist-menu" role="menu" aria-label="Improve with AI">
          <div className="section-label">{editor.state.selection.empty ? "Whole note" : "Selected text"}</div>
          {STYLES.map(([k, l]) => (
            <button key={k} role="menuitem" className="menu-item" onClick={() => void run(k)}>
              {l}
            </button>
          ))}
          <button role="menuitem" className="menu-item" onClick={() => (setOpen(false), editor.view.dom.dispatchEvent(new CustomEvent(PROMPT_EVENT)))}>
            Run a prompt…
          </button>
        </div>
      )}
      <Dialog open={!!result} onClose={() => setResult(null)} label="Review the rewrite" width={900}>
        {result && (
          <div className="rewrite-review">
            <h3>Review the rewrite · {STYLES.find(([k]) => k === result.style)?.[1]}</h3>
            {droppedUrls(result.original, result.text).length > 0 && (
              <div className="alert-strip" style={{ margin: "0 0 10px" }}>
                <AlertTriangle /> The rewrite dropped {droppedUrls(result.original, result.text).length === 1 ? "a link or picture address" : "link or picture addresses"} that was in your text ({droppedUrls(result.original, result.text).join(", ")}). Accepting would lose {droppedUrls(result.original, result.text).length === 1 ? "it" : "them"}.
              </div>
            )}
            {result.new_numbers.length > 0 && (
              <div className="alert-strip" style={{ margin: "0 0 10px" }}>
                <AlertTriangle /> The rewrite contains numbers that weren’t in your text ({result.new_numbers.join(", ")}). Check before accepting.
              </div>
            )}
            {!result.code && withoutFormats(result.original) !== result.original && (
              <div className="alert-strip" style={{ margin: "0 0 10px" }}>
                <AlertTriangle /> This text has underlining, colours, fonts, sizes or alignment. The rewrite comes without them.
              </div>
            )}
            {(result.changes ?? []).length > 0 && (
              <div className="alert-strip" style={{ margin: "0 0 10px" }}>
                <AlertTriangle /> Check before accepting: {(result.changes ?? []).join("; ")}.
              </div>
            )}
            <div className="compare">
              <section>
                <div className="section-label">Your text · removed words struck through (shown as Markdown, so formatting changes show too)</div>
                <pre>
                  {wordDiff(result.code ? result.original : withoutFormats(result.original), result.text).map((p, i) =>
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
                  {wordDiff(result.code ? result.original : withoutFormats(result.original), result.text).map((p, i) =>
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
