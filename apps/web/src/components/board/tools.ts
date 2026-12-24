import type { BoardItem } from "../../lib/board";
import type { Axis } from "../../lib/boardRoom";
import { ArrowUpRight, Frame, Hand, MousePointer2, PenLine, Square, StickyNote, Table as TableIcon, Type } from "lucide-react";
import type { Box, CardRef } from "../../lib/board";
import type { End, Point, Side } from "../../lib/boardArrows";
import type { Handle } from "../../lib/boardGuides";
import { exportPdf, exportPng, exportPptx, exportSvg } from "../boardExtras";

export type Tool = "select" | "hand" | "sticky" | "text" | "shape" | "frame" | "connector" | "pen" | "table";
export const TOOLS: { id: Tool; label: string; icon: typeof Square }[] = [
  { id: "select", label: "Select", icon: MousePointer2 },
  { id: "hand", label: "Pan", icon: Hand },
  { id: "sticky", label: "Sticky note", icon: StickyNote },
  { id: "text", label: "Text", icon: Type },
  { id: "shape", label: "Shape", icon: Square },
  { id: "frame", label: "Frame", icon: Frame },
  { id: "connector", label: "Arrow (drag from an item or from anywhere)", icon: ArrowUpRight },
  { id: "pen", label: "Pen (draw freehand)", icon: PenLine },
  { id: "table", label: "Table", icon: TableIcon },
];

export const EXPORTS = [
  ["PNG image", exportPng],
  ["SVG (vector)", exportSvg],
  ["PDF: one page per frame", exportPdf],
  ["PowerPoint (.pptx)", exportPptx],
] as const;
/** Speaker notes leave the board only when this is chosen, and never from a locked board. */
export const NOTES_EXPORTS = [
  ["PDF with speaker notes", (items: BoardItem[], refs: Record<string, CardRef>, title: string) => exportPdf(items, refs, title, true)],
  ["PowerPoint with speaker notes", (items: BoardItem[], refs: Record<string, CardRef>, title: string) => exportPptx(items, refs, title, true)],
] as const;


export type Drag =
  | { mode: "move"; start: { x: number; y: number }; origin: Map<string, { x: number; y: number }>; moved: boolean; box: Box | null; others: Box[]; /** Alt+drag: the copies that are being moved; the originals stay. */ copies?: Set<string> }
  | { mode: "resize"; id: string; handle: Handle; start: { x: number; y: number }; box: Box; keep: boolean; others: Box[] }
  | { mode: "pan"; start: { x: number; y: number }; vp: { x: number; y: number } }
  | { mode: "marquee"; start: { x: number; y: number }; now: { x: number; y: number }; additive: boolean }
  /** A new arrow; `side` when it began on a quick-connect dot (a plain click there adds a linked item). */
  | { mode: "link"; from: string | Point; start: Point; now: Point; over: string | null; side?: Side }
  /** One end of an arrow is being moved. */
  | { mode: "end"; id: string; end: End; start: Point; now: Point; over: string | null }
  /** Make room: a line at `start`, upright ("x") or level ("y") once the drag shows which; `by` is how far it was pulled. */
  | { mode: "room"; start: Point; axis: Axis | null; by: number; base: BoardItem[] }
  /** A pen or eraser stroke; its points are kept apart (./pen/stroke). */
  | { mode: "pen" };
