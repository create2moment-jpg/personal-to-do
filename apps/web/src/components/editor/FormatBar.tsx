import type { Editor } from "@tiptap/core";
import { Check, ChevronDown, Code, FileCode2, Heading1, Heading2, Heading3, type LucideIcon, Quote } from "lucide-react";
import { type KeyboardEvent, useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { SIZES, TEXT_GROUPS, type TextToolId, tip } from "../../lib/textFormat";
import { cx } from "../../lib/util";
import { isHighlighted, toggleHighlight } from "./highlight";
import { align, ALIGN_TOOLS, alignOf, type AlignTool, clearFormats, inTable, NOTE_TOOLS, run, setValue, VALUE_TOOLS, valueOf, type ValueTool } from "./textFormats";

const isValue = (id: string): id is ValueTool => id in VALUE_TOOLS;
const isAlign = (id: string): id is AlignTool => (ALIGN_TOOLS as readonly string[]).includes(id);

/** Is it on where the cursor is, and what does the button do? */
export function noteTool(editor: Editor, id: Exclude<TextToolId, ValueTool>): { on: boolean; run: () => void } | null {
  const c = () => editor.chain().focus();
  switch (id) {
    case "bold": return { on: editor.isActive("bold"), run: () => c().toggleBold().run() };
    case "italic": return { on: editor.isActive("italic"), run: () => c().toggleItalic().run() };
    case "underline": return { on: editor.isActive("underline"), run: () => c().toggleMark("underline").run() };
    case "strike": return { on: editor.isActive("strike"), run: () => c().toggleStrike().run() };
    case "highlight": return { on: isHighlighted(editor.state), run: () => void run(editor, toggleHighlight) };
    case "bullets": return { on: editor.isActive("bulletList"), run: () => c().toggleBulletList().run() };
    case "numbers": return { on: editor.isActive("orderedList"), run: () => c().toggleOrderedList().run() };
    case "checks": return { on: editor.isActive("taskList"), run: () => c().toggleTaskList().run() };
    case "clear": return { on: false, run: () => void run(editor, clearFormats) };
    default: return isAlign(id) ? { on: alignOf(editor.state) === id, run: () => void run(editor, (s) => align(s, id)) } : null;
  }
}

/** How a font, a size or a colour looks, in the list and on the button. */
function Sample({ tool, id }: { tool: ValueTool; id: string | null }) {
  if (tool === "color") return <span className="tf-swatch" data-none={!id || undefined} style={id ? { background: `var(--tf-${id})` } : undefined} aria-hidden="true" />;
  const style = tool === "font" ? { fontFamily: `var(--tf-font-${id ?? "sans"})` } : { fontSize: `${Math.min(1.8, SIZES.find((x) => x.id === id)?.em ?? 1)}em` };
  return <span className="tf-sample" style={style} aria-hidden="true">Ag</span>;
}

/** The choices for one of them. The one that is on where the cursor is has the check. */
export function ValueList({ editor, tool, done }: { editor: Editor; tool: ValueTool; done: () => void }) {
  const now = valueOf(editor, tool);
  const { normal, options } = VALUE_TOOLS[tool];
  return (
    <div role="group" aria-label={NOTE_TOOLS[tool].label} className={cx("tf-list", tool === "color" && "tf-colors")}>
      {[{ id: null, label: normal }, ...options].map((o) => (
        <button key={o.id ?? ""} type="button" role="menuitemradio" aria-checked={now === o.id} aria-label={o.label} title={o.label} className={cx(now === o.id && "on")} onClick={() => (setValue(editor, tool, o.id), done())}>
          <Sample tool={tool} id={o.id} />
          <span className="tf-name">{o.label}</span>
          {now === o.id && <Check className="tf-check" aria-hidden="true" />}
        </button>
      ))}
    </div>
  );
}

/** ↑ ↓ ← → Home End inside a menu or a toolbar. */
export function roam(e: KeyboardEvent, box: HTMLElement | null, keys: "menu" | "bar") {
  const all = [...(box?.querySelectorAll<HTMLElement>("button:not(:disabled)") ?? [])].filter((b) => keys === "menu" || !b.closest(".tf-menu"));
  const at = all.indexOf(document.activeElement as HTMLElement);
  const step = e.key === "ArrowRight" || (keys === "menu" && e.key === "ArrowDown") ? 1 : e.key === "ArrowLeft" || (keys === "menu" && e.key === "ArrowUp") ? -1 : 0;
  const to = e.key === "Home" ? 0 : e.key === "End" ? all.length - 1 : step ? (at + step + all.length) % all.length : -1;
  if (to < 0 || !all.length) return false;
  e.preventDefault();
  all[to]!.focus();
  return true;
}

function ValueMenu({ editor, tool }: { editor: Editor; tool: ValueTool }) {
  const [open, setOpen] = useState(false);
  const button = useRef<HTMLButtonElement>(null);
  const menu = useRef<HTMLDivElement>(null);
  const [place, setPlace] = useState<{ left: number; top: number } | null>(null);
  const { label, icon: Icon } = NOTE_TOOLS[tool];
  const now = valueOf(editor, tool);
  const name = now ? (VALUE_TOOLS[tool].options.find((o) => o.id === now)?.label ?? "") : VALUE_TOOLS[tool].normal;
  useLayoutEffect(() => {
    if (!open) return setPlace(null);
    const b = button.current!.getBoundingClientRect();
    const m = menu.current!;
    setPlace({ left: Math.max(8, Math.min(b.left, innerWidth - m.offsetWidth - 8)), top: Math.max(8, Math.min(b.bottom + 4, innerHeight - m.offsetHeight - 8)) });
    m.querySelector<HTMLElement>('[aria-checked="true"]')?.focus({ preventScroll: true });
  }, [open]);
  useEffect(() => {
    if (!open) return;
    const out = (e: Event) => !menu.current?.contains(e.target as Node) && !button.current?.contains(e.target as Node) && setOpen(false);
    document.addEventListener("pointerdown", out, true);
    window.addEventListener("resize", out);
    return () => {
      document.removeEventListener("pointerdown", out, true);
      window.removeEventListener("resize", out);
    };
  }, [open]);
  return (
    <>
      <button ref={button} type="button" className={cx("tf-pick", !!now && "on")} aria-haspopup="menu" aria-expanded={open} aria-label={`${label}: ${name}`} title={label} onMouseDown={(e) => e.preventDefault()} onClick={() => setOpen(!open)}>
        <Icon aria-hidden="true" />
        {tool === "color" ? <span className="tf-line" style={now ? { background: `var(--tf-${now})` } : undefined} /> : <span className="tf-now">{name}</span>}
        <ChevronDown className="tf-more" aria-hidden="true" />
      </button>
      {open &&
        createPortal(
          <div
            ref={menu}
            className="nb-menu tf-menu"
            role="menu"
            aria-label={label}
            style={place ?? { visibility: "hidden" }}
            onMouseDown={(e) => e.preventDefault()}
            onKeyDown={(e) => {
              e.stopPropagation();
              if (e.key === "Escape" || e.key === "Tab") {
                e.preventDefault();
                setOpen(false);
                button.current?.focus();
              } else roam(e, menu.current, "menu");
            }}
          >
            <ValueList editor={editor} tool={tool} done={() => setOpen(false)} />
          </div>,
          document.body,
        )}
    </>
  );
}

/** The toolbar above a note. One stop for the Tab key; the arrow keys go along it. */
export function FormatBar({ editor }: { editor: Editor }) {
  const [, force] = useState(0);
  const bar = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const f = () => force((x) => x + 1);
    editor.on("transaction", f);
    editor.on("focus", f);
    editor.on("blur", f);
    return () => {
      editor.off("transaction", f);
      editor.off("focus", f);
      editor.off("blur", f);
    };
  }, [editor]);
  useEffect(() => {
    const all = [...bar.current!.querySelectorAll<HTMLButtonElement>("button")];
    const at = all.find((x) => x === document.activeElement) ?? all.find((x) => !x.disabled);
    for (const x of all) x.tabIndex = x === at ? 0 : -1;
  });
  const c = () => editor.chain().focus();
  const b = (label: string, Icon: LucideIcon, on: boolean, act: () => void, title = label, disabled = false) => (
    <button key={label} type="button" className={cx(on && "on")} aria-label={label} aria-pressed={on} title={title} disabled={disabled} onMouseDown={(e) => e.preventDefault()} onClick={act}>
      <Icon aria-hidden="true" />
    </button>
  );
  const heading = (level: 1 | 2 | 3, Icon: LucideIcon) => b(`Heading ${level}`, Icon, editor.isActive("heading", { level }), () => c().toggleHeading({ level }).run());
  const table = inTable(editor.state);
  const groups = TEXT_GROUPS.map((ids) =>
    ids.flatMap((id) => {
      if (isValue(id)) return <ValueMenu key={id} editor={editor} tool={id} />;
      const t = noteTool(editor, id);
      return t ? b(NOTE_TOOLS[id].label, NOTE_TOOLS[id].icon, t.on, t.run, id === "justify" && table ? "A table has no justified columns" : tip(NOTE_TOOLS[id]), id === "justify" && table) : [];
    }),
  ).filter((g) => g.length);
  const more = [b("Quote", Quote, editor.isActive("blockquote"), () => c().toggleBlockquote().run()), b("Code", Code, editor.isActive("code"), () => c().toggleCode().run()), b("Code block", FileCode2, editor.isActive("codeBlock"), () => c().toggleCodeBlock().run())];
  const all = [[heading(1, Heading1), heading(2, Heading2), heading(3, Heading3)], ...groups.slice(0, -1), more, groups[groups.length - 1]!];
  return (
    <div ref={bar} className={cx("format-bar", !editor.isFocused && "blurred")} role="toolbar" aria-label="Formatting" onKeyDown={(e) => void roam(e, bar.current, "bar")}>
      {all.map((g, i) => (
        <span key={i} className="format-group">
          {g}
        </span>
      ))}
    </div>
  );
}

