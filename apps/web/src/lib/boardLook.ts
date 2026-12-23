/** Copy and paste the look of items (no React): colours, line, font, size and alignment. Never words, the size of the item, links,
 *  votes, pins or groups. What two kinds both have carries across; what the source left as usual becomes usual on the target. */
import type { BoardItem } from "./board";
import { arrowLook } from "./boardArrows";
import { alignNow, defaultAlign, defaultValign, fontOf, sizeOf, valignNow } from "./boardText";

export interface Look {
  fill?: string;
  text?: { font?: string; colour?: string; size: ReturnType<typeof sizeOf>; align: ReturnType<typeof alignNow>; valign: ReturnType<typeof valignNow> };
  /** `dashed` is only known for arrows: a pen line leaves it as it is. */
  line?: { colour?: string; width: number; dashed?: boolean };
}

const PEN = "#3b3b45";
const FILL: Partial<Record<BoardItem["kind"], string>> = { sticky: "yellow", shape: "white", frame: "gray", table: "gray" };
const hasText = (i: BoardItem) => i.kind === "sticky" || i.kind === "shape" || i.kind === "text";

/** The look of one item; null: a picture, a card or a comment has none to copy. */
export function lookOf(i: BoardItem): Look | null {
  const out: Look = {};
  if (FILL[i.kind]) out.fill = i.color ?? FILL[i.kind]!;
  if (hasText(i)) out.text = { font: fontOf(i) ?? undefined, colour: i.style.textColor, size: sizeOf(i), align: alignNow(i), valign: valignNow(i) };
  if (i.kind === "connector") out.line = { colour: arrowLook(i).color ? (i.style.lineColor as string) : undefined, width: arrowLook(i).width, dashed: i.style.line === "dashed" };
  if (i.kind === "drawing") out.line = { colour: i.color && i.color !== PEN ? i.color : undefined, width: i.style.stroke ?? 3 };
  return Object.keys(out).length ? out : null;
}

/** The change that gives `i` this look; empty when they have nothing in common. */
export function withLook(i: BoardItem, look: Look): Partial<BoardItem> {
  const patch: Partial<BoardItem> = {};
  let style: BoardItem["style"] | null = null;
  const set = (more: Record<string, unknown>) => {
    style = { ...(style ?? i.style), ...more } as BoardItem["style"];
    for (const [k, v] of Object.entries(more)) if (v === undefined) delete (style as Record<string, unknown>)[k];
  };
  if (look.fill && FILL[i.kind]) patch.color = look.fill;
  const t = look.text;
  if (t && hasText(i)) {
    const size = t.size === "m" ? undefined : t.size;
    set({
      font: t.font,
      textColor: t.colour,
      // a text item keeps its size under its own name
      ...(i.kind === "text" ? { textSize: size, size: undefined } : { size, textSize: undefined }),
      align: t.align === defaultAlign(i) ? undefined : t.align,
      valign: t.valign === defaultValign(i) ? undefined : t.valign,
    });
  }
  const l = look.line;
  if (l && i.kind === "connector") set({ lineColor: l.colour, stroke: l.width === 2 ? undefined : l.width, ...(l.dashed !== undefined && { line: l.dashed ? "dashed" : undefined }) });
  if (l && i.kind === "drawing") {
    // a pen keeps its colour as a value, not as a name
    patch.color = l.colour ? arrowLook({ ...i, style: { lineColor: l.colour } }).color : PEN;
    set({ stroke: l.width });
  }
  if (style) patch.style = style;
  return patch;
}
