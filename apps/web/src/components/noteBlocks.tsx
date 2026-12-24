import { useQuery } from "@tanstack/react-query";
import { NOTE_DRAWING_EVENT } from "./drawing/NoteDrawing";
import { PROMPT_EVENT } from "../lib/promptRuns";
import { useEffect, useState } from "react";
import { createPortal } from "react-dom";
import Table from "@tiptap/extension-table";
import TableCell from "@tiptap/extension-table-cell";
import TableHeader from "@tiptap/extension-table-header";
import TableRow from "@tiptap/extension-table-row";
import TaskItem from "@tiptap/extension-task-item";
import TaskList from "@tiptap/extension-task-list";
import { Extension, type Editor } from "@tiptap/core";
import type { Node as PMNode } from "@tiptap/pm/model";
import { Plugin, PluginKey, TextSelection } from "@tiptap/pm/state";
import { Decoration, DecorationSet } from "@tiptap/pm/view";
import { EditorContent, useEditor } from "@tiptap/react";
import StarterKit from "@tiptap/starter-kit";
import { Flag,
  AlertTriangle,
  ChevronRight,
  CalendarDays,
  CheckSquare,
  ClipboardPaste,
  ImagePlus,
  Paperclip,
  Clock,
  Code,
  FileInput,
  Heading1,
  Heading2,
  Heading3,
  Info,
  LayoutDashboard, PenTool, LayoutTemplate, Sparkles,
  Lightbulb,
  Link2,
  List,
  ListOrdered,
  ListPlus,
  ListTodo,
  Lock,
  Minus,
  Quote,
  Sigma,
  Signpost,
  Table as TableIcon,
  Variable,
  Workflow,
  type LucideIcon,
} from "lucide-react";
import { LineMarks, MARK_KINDS, MARKS, markLine } from "./editor/lineMarks";
import { taskTieStorage } from "./editor/taskTie";
import { Markdown } from "tiptap-markdown";
import { CodeCopy } from "./noteCodeCopy";
import { api } from "../lib/api";
import { calloutLabel } from "./editor/calloutLabel";
import { Highlights } from "./editor/highlight";
import { ALIGN_TOOLS, alignText, clearFormats, NOTE_TOOLS, run, setValue, VALUE_TOOLS, type ValueTool } from "./editor/textFormats";
import { FormatsOnly, withoutFormats } from "../lib/noteFormats";
import { isPlainEdit } from "./editor/plainEdit";
import { Diagrams } from "./noteDiagram";
import { MATH_LANG } from "./mathScan";
import { Maths } from "./noteMath";
import { titleKey } from "./wikilink";

// ---------------------------------------------------------------- callouts (B-039)

/** Obsidian callout types we style; others fall back to "note". */
export const CALLOUTS = ["note", "info", "tip", "success", "question", "warning", "danger", "important", "example", "quote", "decision"] as const;
const CALLOUT_RE = /^(\[!([a-zA-Z]+)\][+-]?)[ \t]*/;
const calloutKey = new PluginKey<CalloutState>("callouts");

interface CalloutBox {
  pos: number;
  end: number;
  kind: string;
  /** Its name as the label says it; "" when the title is the name. */
  name: string;
  /** Lengths in its first line: the `[!tip]`, that with the blanks after it, and the whole line. */
  mark: number;
  skip: number;
  line: number;
}
interface CalloutState {
  boxes: CalloutBox[];
  /** The callout with the cursor in its first line: it shows what is written there, `[!tip]` and all. */
  at: number | null;
  focused: boolean;
  set: DecorationSet;
}

function calloutBoxes(doc: PMNode): CalloutBox[] {
  const out: CalloutBox[] = [];
  doc.descendants((node, pos) => {
    if (node.type.name !== "blockquote") return !node.isTextblock;
    const first = node.firstChild;
    const m = first?.type.name === "paragraph" && first.firstChild?.isText ? CALLOUT_RE.exec(first.firstChild.text!) : null;
    if (m) {
      const word = m[2]!.toLowerCase();
      const title = first!.textBetween(m[0].length, first!.content.size, "", (n) => (n.type.name === "hardBreak" ? "\n" : " ")).split("\n")[0]!;
      let line = first!.content.size;
      first!.forEach((n, at) => void (n.type.name === "hardBreak" && at < line && (line = at)));
      out.push({ pos, end: pos + node.nodeSize, kind: (CALLOUTS as readonly string[]).includes(word) ? word : "note", name: title.trim().toLowerCase() === word ? "" : word[0]!.toUpperCase() + word.slice(1), mark: m[1]!.length, skip: m[0].length, line });
    }
    return true;
  });
  return out;
}

function drawCallouts(doc: PMNode, boxes: CalloutBox[], at: number | null): DecorationSet {
  return DecorationSet.create(
    doc,
    boxes.flatMap((b) => {
      const start = b.pos + 2;
      const box = Decoration.node(b.pos, b.end, { class: `callout callout-${b.kind}`, "data-callout": b.kind });
      if (b.pos === at) return [box, Decoration.inline(start, start + b.mark, { class: "callout-marker" })];
      return [box, Decoration.inline(start, start + b.skip, { class: "callout-marker hl-hidden" }), Decoration.widget(start, () => calloutLabel(b.kind, b.name), { side: -1, key: `callout|${b.kind}|${b.name}`, ignoreSelection: true })];
    }),
  );
}

/** Blockquotes that start with [!note], [!tip], [!warning] … render as callouts (Obsidian syntax), with an icon and a name for the `[!…]`. */
export const Callouts = Extension.create({
  name: "callouts",
  addProseMirrorPlugins() {
    const cursor = (boxes: CalloutBox[], focused: boolean, { from, to }: { from: number; to: number }) => (focused ? (boxes.find((b) => from <= b.pos + 2 + b.line && to >= b.pos + 2)?.pos ?? null) : null);
    return [
      new Plugin<CalloutState>({
        key: calloutKey,
        state: {
          init: (_, state) => {
            const boxes = calloutBoxes(state.doc);
            return { boxes, at: null, focused: false, set: drawCallouts(state.doc, boxes, null) };
          },
          apply: (tr, old) => {
            const focused = tr.getMeta("focus") ? true : tr.getMeta("blur") ? false : old.focused;
            const along = tr.docChanged && isPlainEdit(tr);
            const boxes = !tr.docChanged ? old.boxes : along ? old.boxes.map((b) => ({ ...b, pos: tr.mapping.map(b.pos), end: tr.mapping.map(b.end) })) : calloutBoxes(tr.doc);
            const at = cursor(boxes, focused, tr.selection);
            const was = old.at === null ? null : tr.mapping.map(old.at);
            if (at === was && !tr.docChanged) return focused === old.focused ? old : { ...old, focused };
            return { boxes, at, focused, set: along && at === was ? old.set.map(tr.mapping, tr.doc) : drawCallouts(tr.doc, boxes, at) };
          },
        },
        props: { decorations: (state) => calloutKey.getState(state)?.set },
      }),
    ];
  },
});

// ---------------------------------------------------------------- "/" menu (B-040)

export interface SlashCommand {
  id: string;
  label: string;
  hint: string;
  keywords: string;
  icon: LucideIcon;
  run: (editor: Editor) => void;
  /** Shown only when something was typed after the slash: the list stays short. */
  onDemand?: boolean;
}

const pad = (n: number) => String(n).padStart(2, "0");
/** A callout with a title line and an empty body line under it: the cursor lands in the body, not in the title. */
const callout = (kind: string) => (e: Editor) => {
  const title = kind[0]!.toUpperCase() + kind.slice(1);
  e.chain()
    .focus()
    .insertContent({
      type: "blockquote",
      content: [
        { type: "paragraph", content: [{ type: "text", text: `[!${kind}] ${title}` }] },
        { type: "paragraph" },
      ],
    })
    .run();
};

/** A toggle: a line that stays, and what is folded away under it. The cursor goes to that line, where its name is typed. */
const toggle = (e: Editor) => {
  e.chain()
    .focus()
    .insertContent({ type: "blockquote", content: [{ type: "paragraph", content: [{ type: "text", text: "[!note]- Toggle" }] }, { type: "paragraph" }] })
    .command(({ tr, state }) => {
      const $at = tr.selection.$from;
      if ($at.depth < 2) return true;
      const start = $at.before($at.depth - 1) + 2;
      const name = "[!note]- ".length;
      if (state.doc.textBetween(start, start + name) === "[!note]- ") tr.setSelection(TextSelection.create(tr.doc, start + name, start + name + "Toggle".length));
      return true;
    })
    .run();
};

/** Insert maths delimiters and put the cursor `back` characters from the end, between them. */
function insertMath(e: Editor, source: string, back: number) {
  e.chain().focus().insertContent({ type: "text", text: source }).run(); // not a string: that would be parsed as Markdown, collapsing the spaces
  e.commands.setTextSelection(e.state.selection.from - back);
}

/** Asks the page to show the template picker for this editor. */
export const TEMPLATE_EVENT = "ppos-insert-template";

export const SLASH_COMMANDS: SlashCommand[] = [
  { id: "h1", label: "Heading 1", hint: "Big section title", keywords: "title h1 heading", icon: Heading1, run: (e) => e.chain().focus().setNode("heading", { level: 1 }).run() },
  { id: "h2", label: "Heading 2", hint: "Section", keywords: "h2 heading subtitle", icon: Heading2, run: (e) => e.chain().focus().setNode("heading", { level: 2 }).run() },
  { id: "h3", label: "Heading 3", hint: "Small section", keywords: "h3 heading", icon: Heading3, run: (e) => e.chain().focus().setNode("heading", { level: 3 }).run() },
  { id: "bullets", label: "Bullet list", hint: "- item", keywords: "list bullets ul", icon: List, run: (e) => e.chain().focus().toggleBulletList().run() },
  { id: "numbers", label: "Numbered list", hint: "1. item", keywords: "list numbered ordered ol", icon: ListOrdered, run: (e) => e.chain().focus().toggleOrderedList().run() },
  { id: "todo", label: "Checklist", hint: "[ ] to do", keywords: "todo task checkbox checklist", icon: CheckSquare, run: (e) => e.chain().focus().toggleTaskList().run() },
  { id: "task", label: "Make a task", hint: "from this line", keywords: "make task todo tie action", icon: ListTodo, run: (e) => taskTieStorage(e)?.make?.(false) },
  { id: "task-keep", label: "Make a task and keep it here", hint: "as a checklist line", keywords: "make task keep tie action", icon: ListPlus, run: (e) => taskTieStorage(e)?.make?.(true), onDemand: true },
  ...MARK_KINDS.map((k): SlashCommand => ({ id: `mark-${k.replace(" ", "-")}`, label: `Mark: ${MARKS[k].name.toLowerCase()}`, hint: MARKS[k].shown, keywords: `mark flag sign ${k}`, icon: Flag, run: (e) => markLine(e, k), onDemand: true })),
  { id: "quote", label: "Quote", hint: "> quote", keywords: "quote blockquote", icon: Quote, run: (e) => e.chain().focus().toggleBlockquote().run() },
  { id: "note", label: "Callout: note", hint: "> [!note]", keywords: "callout note box", icon: Info, run: callout("note") },
  { id: "tip", label: "Callout: tip", hint: "> [!tip]", keywords: "callout tip idea hint box", icon: Lightbulb, run: callout("tip") },
  { id: "decision", label: "Decision", hint: "> [!decision]", keywords: "callout decision decided agreed outcome record box", icon: Signpost, run: callout("decision") },
  { id: "toggle", label: "Toggle", hint: "> [!note]-", keywords: "toggle fold collapse details collapsible section", icon: ChevronRight, run: toggle },
  { id: "warning", label: "Callout: warning", hint: "> [!warning]", keywords: "callout warning caution risk box", icon: AlertTriangle, run: callout("warning") },
  { id: "code", label: "Code block", hint: "```", keywords: "code snippet pre", icon: Code, run: (e) => e.chain().focus().toggleCodeBlock().run() },
  {
    id: "diagram",
    label: "Diagram",
    hint: "Mermaid flowchart",
    keywords: "diagram mermaid flowchart chart graph sequence",
    icon: Workflow,
    run: (e) => e.chain().focus().insertContent({ type: "codeBlock", attrs: { language: "mermaid" }, content: [{ type: "text", text: "graph TD\n  A[Start] --> B[Done]" }] }).run(),
  },
  { id: "math-block", label: "Maths block", hint: "$$ LaTeX $$", keywords: "math maths latex equation formula katex block", icon: Sigma, run: (e) => e.chain().focus().insertContent({ type: "codeBlock", attrs: { language: MATH_LANG } }).run() },
  { id: "math-inline", label: "Inline maths", hint: "$ LaTeX $", keywords: "math maths latex equation formula katex inline", icon: Variable, run: (e) => insertMath(e, "$$", 1) },
  { id: "table", label: "Table", hint: "3 × 3", keywords: "table grid", icon: TableIcon, run: (e) => e.chain().focus().insertTable({ rows: 3, cols: 3, withHeaderRow: true }).run() },
  { id: "screenshot", label: "Paste a screenshot", hint: "from the clipboard", keywords: "screenshot picture image paste clipboard photo", icon: ClipboardPaste, run: (e) => void e.view.dom.dispatchEvent(new CustomEvent("ppos:note-picture", { detail: "paste" })) },
  { id: "picture", label: "Picture from a file", hint: "PNG, JPEG, GIF, WebP", keywords: "picture image file photo upload", icon: ImagePlus, run: (e) => void e.view.dom.dispatchEvent(new CustomEvent("ppos:note-picture", { detail: "file" })) },
  { id: "file", label: "File", hint: "PDF, Word, zip, …", keywords: "file attach attachment pdf word excel zip upload document", icon: Paperclip, run: (e) => void e.view.dom.dispatchEvent(new CustomEvent("ppos:note-picture", { detail: "attach" })) },
  { id: "divider", label: "Divider", hint: "---", keywords: "divider line hr rule separator", icon: Minus, run: (e) => e.chain().focus().setHorizontalRule().run() },
  { id: "link", label: "Link to a note", hint: "[[Note]]", keywords: "link wiki note reference", icon: Link2, run: (e) => e.chain().focus().insertContent("[[").run() },
  { id: "embed", label: "Embed a note", hint: "![[Note]] shows it here", keywords: "embed transclude include note", icon: FileInput, run: (e) => e.chain().focus().insertContent("![[").run() },
  { id: "drawing", label: "Drawing", hint: "a new board, here", keywords: "drawing draw sketch whiteboard excalidraw diagram", icon: PenTool, run: (e) => void e.view.dom.dispatchEvent(new CustomEvent(NOTE_DRAWING_EVENT)) },
  { id: "board", label: "Embed a board", hint: "[[board:Name]]", keywords: "board whiteboard miro embed", icon: LayoutDashboard, run: (e) => e.chain().focus().insertContent("[[board:").run() },
  { id: "prompt", label: "Run a prompt", hint: "from the Prompt Book", keywords: "prompt ai run ask summarise model", icon: Sparkles, run: (e) => void e.view.dom.dispatchEvent(new CustomEvent(PROMPT_EVENT)) },
  { id: "template", label: "Template", hint: "Insert one here", keywords: "template snippet insert meeting daily", icon: LayoutTemplate, run: (e) => void e.view.dom.dispatchEvent(new CustomEvent(TEMPLATE_EVENT)) },
  {
    id: "date",
    label: "Today's date",
    hint: "YYYY-MM-DD",
    keywords: "date today day",
    icon: CalendarDays,
    run: (e) => {
      const d = new Date();
      e.chain().focus().insertContent(`${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`).run();
    },
  },
  {
    id: "time",
    label: "Current time",
    hint: "HH:MM",
    keywords: "time now clock",
    icon: Clock,
    run: (e) => {
      const d = new Date();
      e.chain().focus().insertContent(`${pad(d.getHours())}:${pad(d.getMinutes())}`).run();
    },
  },
  // for the paragraph the cursor is in, or for what is typed next
  ...ALIGN_TOOLS.map((a): SlashCommand => ({ id: `align-${a}`, label: NOTE_TOOLS[a].label, hint: "this paragraph", keywords: "align text center centre left right justify", icon: NOTE_TOOLS[a].icon, run: (e) => void alignText(e, a), onDemand: a === "left" || a === "justify" })),
  ...(["underline", "strike"] as const).map((m): SlashCommand => ({ id: m, label: NOTE_TOOLS[m].label, hint: "what you type next", keywords: "format text", icon: NOTE_TOOLS[m].icon, run: (e) => e.chain().focus().setMark(m).run(), onDemand: true })),
  ...(Object.keys(VALUE_TOOLS) as ValueTool[]).flatMap((t) =>
    VALUE_TOOLS[t].options.map((o): SlashCommand => ({ id: `${t}-${o.id}`, label: `${NOTE_TOOLS[t].label}: ${o.label}`, hint: "what you type next", keywords: `format text font size color colour ${o.label.toLowerCase()}`, icon: NOTE_TOOLS[t].icon, run: (e) => setValue(e, t, o.id), onDemand: true })),
  ),
  { id: "clear", label: NOTE_TOOLS.clear.label, hint: "this paragraph as plain text", keywords: "clear remove plain format text", icon: NOTE_TOOLS.clear.icon, run: (e) => void run(e, clearFormats), onDemand: true },
];

/** Commands matching what was typed after "/" (label first, then keywords). */
export function filterSlash(query: string): SlashCommand[] {
  const q = query.trim().toLowerCase();
  if (!q) return SLASH_COMMANDS.filter((c) => !c.onDemand);
  const starts = SLASH_COMMANDS.filter((c) => c.label.toLowerCase().startsWith(q));
  const rest = SLASH_COMMANDS.filter((c) => !starts.includes(c) && (c.label.toLowerCase().includes(q) || c.keywords.split(" ").some((k) => k.startsWith(q))));
  return [...starts, ...rest];
}

/** The "/query" just before the cursor, if the slash starts a word. */
export function slashQuery(textBefore: string): string | null {
  const m = /(?:^|\s)\/([a-z0-9]{0,20})$/i.exec(textBefore);
  return m ? m[1]! : null;
}

// ---------------------------------------------------------------- ![[embeds]] (B-038)

export interface EmbedRef {
  title: string;
  heading: string | null;
}

/** `![[diagram.png]]`: a file, not a note (a vault import brings Markdown only). */
export const ATTACHMENT = /\.(png|jpe?g|gif|webp|svg|bmp|avif|pdf|mp3|mp4|m4a|wav|ogg|webm|mov|docx?|xlsx?|pptx?|zip|csv)$/i;

/** Names of the files embedded with `![[name.png]]`. */
export function findAttachments(body: string): string[] {
  const plain = body.replace(/\\([[\]|!#])/g, "$1");
  const names = [...plain.matchAll(/!\[\[([^[\]\n|#]+?)(?:[|#][^[\]\n]*)?\]\]/g)].map((m) => m[1]!.trim()).filter((n) => ATTACHMENT.test(n));
  return [...new Set(names)];
}

/** ![[Title]] and ![[Title#Heading]] in a note body (the editor may escape the brackets). */
export function findEmbeds(body: string): EmbedRef[] {
  const plain = body.replace(/\\([[\]|!#])/g, "$1");
  const seen = new Set<string>();
  const out: EmbedRef[] = [];
  for (const m of plain.matchAll(/!\[\[([^[\]\n|]+?)(?:\|[^[\]\n]*)?\]\]/g)) {
    const [t, h] = m[1]!.split("#", 2);
    const title = t!.trim();
    if (!title || title.toLowerCase().startsWith("board:") || ATTACHMENT.test(title)) continue;
    const key = `${titleKey(title)}#${(h ?? "").trim().toLowerCase()}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({ title, heading: h?.trim() || null });
  }
  return out;
}

/** Only the part of a Markdown body under one heading (down to the next heading of the same or a higher level). */
export function section(body: string, heading: string): string | null {
  const lines = body.split("\n");
  const want = heading.trim().toLowerCase();
  const start = lines.findIndex((l) => /^#{1,6}\s/.test(l) && withoutFormats(l).replace(/^#{1,6}\s+/, "").replace(/\\(.)/g, "$1").trim().toLowerCase() === want);
  if (start < 0) return null;
  const level = /^(#+)/.exec(lines[start]!)![1]!.length;
  let end = lines.length;
  for (let i = start + 1; i < lines.length; i++) {
    const m = /^(#{1,6})\s/.exec(lines[i]!);
    if (m && m[1]!.length <= level) {
      end = i;
      break;
    }
  }
  return lines.slice(start, end).join("\n");
}

function ReadOnlyMarkdown({ markdown }: { markdown: string }) {
  const editor = useEditor(
    {
      editable: false,
      extensions: [StarterKit, TaskList, TaskItem.configure({ nested: true }), Table, TableRow, TableHeader, TableCell, Markdown.configure({ html: true }), ...FormatsOnly, Callouts, Diagrams, Maths, Highlights, CodeCopy, LineMarks],
      content: markdown,
    },
    [markdown],
  );
  return <EditorContent editor={editor} className="embed-body" />;
}

function NoteEmbed({ embed, titles, onOpen }: { embed: EmbedRef; titles: { id: string; title: string }[]; onOpen: (id: string | null, title: string) => void }) {
  const hit = titles.find((t) => titleKey(t.title) === titleKey(embed.title));
  const { data: note } = useQuery({ queryKey: ["note", hit?.id], queryFn: () => api.note(hit!.id), enabled: !!hit, staleTime: 15_000 });
  const label = embed.heading ? `${embed.title} › ${embed.heading}` : embed.title;
  let content: JSX.Element;
  if (!hit) content = <div className="faint">No note called “{embed.title}” yet — click to create it.</div>;
  else if (!note) content = <div className="faint">Loading…</div>;
  else if (note.sealed)
    content = (
      <div className="faint">
        <Lock size={12} /> Locked note
      </div>
    );
  else {
    const md = embed.heading ? section(note.body, embed.heading) : note.body;
    content = md === null ? <div className="faint">No heading “{embed.heading}” in that note.</div> : md.trim() ? <ReadOnlyMarkdown markdown={md} /> : <div className="faint">Empty note</div>;
  }
  return (
    <figure className="note-embed" aria-label={`Embedded note ${label}`} data-lock-kind={note ? "note" : undefined} data-lock-id={note?.id} data-secret={note?.locked ? "" : undefined}>
      <figcaption>
        <button className="link-like" onClick={() => onOpen(hit?.id ?? null, embed.title)} title="Open this note">
          <FileInput size={13} /> {label}
        </button>
      </figcaption>
      {content}
    </figure>
  );
}

// Where each ![[embed]] is written: a slot right after its paragraph (a widget inside the editor) that the cards below are drawn into.
export interface EmbedSlot {
  key: string;
  el: HTMLElement;
  embeds: EmbedRef[];
  files: string[];
}
interface SlotState {
  set: DecorationSet;
  slots: EmbedSlot[];
}
const slotKey = new PluginKey<SlotState>("embedSlots");

export const EmbedSlots = Extension.create({
  name: "embedSlots",
  addProseMirrorPlugins() {
    const els = new Map<string, HTMLElement>(); // a slot keeps its element while the text around it changes (the cards inside stay mounted)
    const build = (doc: PMNode): SlotState => {
      const decos: Decoration[] = [];
      const slots: EmbedSlot[] = [];
      const used = new Set<string>();
      doc.descendants((node, pos) => {
        if (!node.isTextblock) return true;
        if (node.type.spec.code) return false;
        const text = node.textContent;
        if (!text.includes("![[")) return false;
        const embeds = findEmbeds(text);
        const files = findAttachments(text);
        if (!embeds.length && !files.length) return false;
        const base = [...embeds.map((e) => `${e.title}#${e.heading ?? ""}`), ...files].join("|");
        let n = 0;
        while (used.has(`${base}~${n}`)) n++;
        const key = `${base}~${n}`;
        used.add(key);
        let el = els.get(key);
        if (!el) {
          el = document.createElement("div");
          el.className = "note-embed-slot";
          el.contentEditable = "false";
          els.set(key, el);
        }
        const dom = el;
        decos.push(Decoration.widget(pos + node.nodeSize, () => dom, { key, side: 1, ignoreSelection: true, stopEvent: () => true }));
        slots.push({ key, el: dom, embeds, files });
        return false;
      });
      for (const k of [...els.keys()]) if (!used.has(k)) els.delete(k);
      return { set: DecorationSet.create(doc, decos), slots };
    };
    return [
      new Plugin<SlotState>({
        key: slotKey,
        state: { init: (_c, { doc }) => build(doc), apply: (tr, value) => (tr.docChanged ? build(tr.doc) : value) },
        props: { decorations: (state) => slotKey.getState(state)?.set },
      }),
    ];
  },
});

/** Live, read-only copies of the notes this note embeds with ![[…]], drawn where each embed is written. */
export function NoteEmbeds({ editor, selfId, onOpen }: { editor: Editor | null; selfId: string; onOpen: (id: string | null, title: string) => void }) {
  const { data: titles = [] } = useQuery({ queryKey: ["note-titles"], queryFn: api.noteTitles, staleTime: 5_000 });
  const [slots, setSlots] = useState<EmbedSlot[]>([]);
  useEffect(() => {
    if (!editor) return;
    let last: SlotState | undefined;
    const read = () => {
      const st = slotKey.getState(editor.state);
      if (st && st !== last) {
        last = st;
        setSlots(st.slots);
      }
    };
    read();
    editor.on("transaction", read);
    return () => void editor.off("transaction", read);
  }, [editor]);
  return (
    <>
      {slots.map((slot) => {
        const embeds = slot.embeds.filter((e) => titles.find((t) => titleKey(t.title) === titleKey(e.title))?.id !== selfId);
        if (!embeds.length && !slot.files.length) return null;
        return createPortal(
          <section className="note-embeds" aria-label="Embedded notes">
            {slot.files.map((f) => (
              <div key={f} className="faint note-attachment">
                Attachment “{f}” is not part of this note (imports bring Markdown only).
              </div>
            ))}
            {embeds.map((e) => (
              <NoteEmbed key={`${e.title}#${e.heading ?? ""}`} embed={e} titles={titles} onOpen={onOpen} />
            ))}
          </section>,
          slot.el,
          slot.key,
        );
      })}
    </>
  );
}
