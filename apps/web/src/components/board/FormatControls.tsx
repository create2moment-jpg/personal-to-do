import { useEffect, useRef, useState } from "react";
import { alignNow, type BoardItem, defaultAlign, defaultValign, fontOf, hasFormat, sizeOf, valignNow } from "../../lib/board";
import { headOf, scan, setLink, toAddress } from "../../lib/boardFormat";
import { COLORS, FONTS, MORE_LABEL, TEXT_TOOLS, type TextToolId, tip } from "../../lib/textFormat";
import { cx } from "../../lib/util";
import { activeEditor, inTextBar, type OpenEditor, useEditorVersion } from "./activeEditor";
import { atCaret, clearLooks, fits, formatItems, type FormatOp, formatOpen, has, whole } from "./formatOps";

const OPS: Record<string, FormatOp> = { bold: "bold", italic: "italic", underline: "underline", strike: "strike", bullets: "bullet", numbers: "number", checks: "check" };
const SIZES = [["s", "Small", "S"], ["m", "Medium", "M"], ["l", "Large", "L"], ["xl", "Extra large", "XL"]] as const;
type Style = BoardItem["style"];

function Tool({ id, on, onClick, disabled }: { id: TextToolId; on?: boolean; onClick: () => void; disabled?: boolean }) {
  const t = TEXT_TOOLS[id];
  return (
    <button type="button" className={cx("btn icon sm ghost", on && "on")} aria-label={t.label} aria-pressed={on} title={tip(t)} disabled={disabled} onClick={onClick}>
      <t.icon />
    </button>
  );
}

/** The button that opens the rest. */
export function MoreText({ open, onClick }: { open: boolean; onClick: () => void }) {
  return (
    <button type="button" className={cx("btn sm ghost b-aa", open && "on")} aria-label={MORE_LABEL} aria-expanded={open} title="Text format: font, size, colour, lists, alignment" onClick={onClick}>
      Aa
    </button>
  );
}

/** Font, size, colour and place are for whole items and are settings; the looks and lists are for the words. */
export function FormatPanel({ items, words, onStyle, onItems }: { items: BoardItem[]; words: boolean; onStyle: (patch: (i: BoardItem) => Partial<BoardItem>) => void; onItems: (patch: (i: BoardItem) => Partial<BoardItem>) => void }) {
  const texts = items.filter(hasFormat);
  const first = texts[0];
  if (!first) return null;
  const set = (patch: (i: BoardItem) => Style) => onStyle((i) => (hasFormat(i) ? { style: { ...i.style, ...patch(i) } } : {}));
  const size = sizeOf(first);
  const color = COLORS.find((c) => c.id === first.style.textColor)?.id;
  const row = (label: string, children: React.ReactNode) => (
    <div className="b-tf-row" role="group" aria-label={label}>
      {children}
    </div>
  );
  return (
    <>
      {row("Font", FONTS.map((f) => {
        const on = (fontOf(first) ?? "sans") === f.id;
        return (
          <button key={f.id} type="button" className={cx("btn sm ghost", on && "on")} aria-label={`Font ${f.label}`} aria-pressed={on} style={{ fontFamily: `var(--tf-font-${f.id})` }} onClick={() => set(() => ({ font: f.id === "sans" ? undefined : f.id }))}>
            {f.label}
          </button>
        );
      }))}
      {row("Text size", SIZES.map(([id, label, short]) => (
        <button key={id} type="button" className={cx("btn sm ghost", size === id && "on")} aria-label={`Text size ${label.toLowerCase()}`} aria-pressed={size === id} onClick={() => set((i) => (i.kind === "text" ? { textSize: id === "m" ? undefined : id, size: undefined } : { size: id }))}>
          {short}
        </button>
      )))}
      {row("Text colour", (
        <>
          <button type="button" className={cx("b-swatch b-ink", !color && "on")} aria-label="Text colour normal" title="Normal" aria-pressed={!color} onClick={() => set(() => ({ textColor: undefined }))}>
            A
          </button>
          {COLORS.map((c) => (
            <button key={c.id} type="button" className={cx("b-swatch b-ink", color === c.id && "on")} style={{ color: `var(--tf-${c.id})` }} aria-label={`Text colour ${c.label.toLowerCase()}`} title={c.label} aria-pressed={color === c.id} onClick={() => set(() => ({ textColor: c.id }))}>
              A
            </button>
          ))}
        </>
      ))}
      {words && row("Words", (
        <>
          {(["bold", "italic", "underline", "strike"] as const).map((id) => <Tool key={id} id={id} on={texts.every((i) => has(OPS[id]!, whole(i)))} onClick={() => onItems(formatItems(OPS[id]!, texts))} />)}
          <span className="b-sep" />
          {(["bullets", "numbers", "checks"] as const).map((id) => <Tool key={id} id={id} on={texts.every((i) => has(OPS[id]!, whole(i)))} onClick={() => onItems(formatItems(OPS[id]!, texts))} />)}
        </>
      ))}
      {row("Alignment", (
        <>
          {(["left", "center", "right"] as const).map((a) => <Tool key={a} id={a} on={alignNow(first) === a} onClick={() => set((i) => ({ align: a === defaultAlign(i) ? undefined : a }))} />)}
          <span className="b-sep" />
          {(["top", "middle", "bottom"] as const).map((a) => <Tool key={a} id={a} on={valignNow(first) === a} onClick={() => set((i) => ({ valign: a === defaultValign(i) ? undefined : a }))} />)}
          <span className="b-sep" />
          <Tool
            id="clear"
            onClick={() => {
              const ed = words ? null : activeEditor();
              if (ed) {
                const s = ed.read();
                ed.write(clearLooks(s.start === s.end ? { ...s, start: 0, end: s.text.length } : s));
              } else onItems((i) => (hasFormat(i) ? { text: clearLooks(whole(i)).text } : {}));
              set(() => ({ font: undefined, size: undefined, textSize: undefined, textColor: undefined, align: undefined, valign: undefined }));
            }}
          />
        </>
      ))}
    </>
  );
}

/** The address of the link the caret is in. */
function linkAt(ed: OpenEditor): string {
  const s = ed.read();
  const from = s.text.lastIndexOf("\n", s.start - 1) + 1;
  const stop = s.text.indexOf("\n", s.start);
  const line = s.text.slice(from, stop < 0 ? undefined : stop);
  const link = scan(line, headOf(line)?.length ?? 0).find((p) => p.href && from + p.from <= s.start && from + p.to >= s.start);
  return link?.href ?? "";
}

/** The tools above a text that is being edited: for the words that are selected. */
export function EditingTools({ more, onMore }: { more: boolean; onMore: () => void }) {
  useEditorVersion();
  const [link, setAddress] = useState<{ value: string; error: string | null } | null>(null);
  const field = useRef<HTMLInputElement>(null);
  const ed = activeEditor();
  useEffect(() => {
    const ask = () => {
      const now = activeEditor();
      if (now) setAddress({ value: linkAt(now), error: null });
    };
    window.addEventListener("ppos-board-link", ask);
    return () => window.removeEventListener("ppos-board-link", ask);
  }, []);
  const asking = !!link;
  useEffect(() => {
    if (asking) field.current?.select();
  }, [asking]);
  if (!ed) return null; // the plain box, before the other one is here
  const back = () => {
    setAddress(null);
    ed.focus();
  };
  if (link)
    return (
      <form
        className="b-tf-link"
        onSubmit={(e) => {
          e.preventDefault();
          const url = toAddress(link.value);
          if (!url) return setAddress({ value: link.value, error: "Write a web address (https://…) or an e-mail address." });
          const s = ed.read();
          ed.write(fits(setLink(s, url), s));
          back();
        }}
        onKeyDown={(e) => {
          e.stopPropagation();
          if (e.key !== "Escape") return;
          e.preventDefault();
          back();
        }}
      >
        <input ref={field} className="input" aria-label="Link address" aria-invalid={!!link.error} placeholder="https://…" value={link.value} onChange={(e) => setAddress({ value: e.target.value, error: null })} onMouseDown={(e) => e.stopPropagation()} />
        <button type="submit" className="btn sm primary">
          Add link
        </button>
        {link.error && (
          <span role="alert" className="b-tf-error">
            {link.error}
          </span>
        )}
      </form>
    );
  const s = atCaret(ed.read());
  const tool = (id: keyof typeof TEXT_TOOLS) => <Tool key={id} id={id} on={has(OPS[id]!, s)} onClick={() => formatOpen(ed, OPS[id]!)} />;
  return (
    <>
      {(["bold", "italic", "underline", "strike"] as const).map(tool)}
      <Tool id="link" onClick={() => setAddress({ value: linkAt(ed), error: null })} />
      <span className="b-sep" />
      {(["bullets", "numbers", "checks"] as const).map(tool)}
      <span className="b-sep" />
      <MoreText open={more} onClick={onMore} />
    </>
  );
}

/** When the focus leaves the toolbar for somewhere else, the text is saved and closed. */
export const leftBar = (e: React.FocusEvent) => {
  const to = e.relatedTarget as HTMLElement | null;
  if (!inTextBar(to) && !to?.closest(".b-editor") && document.activeElement !== e.target) activeEditor()?.close();
};
