/** Marking up a picture (B-131). The marks are drawn into a new picture, pixel by pixel: what is blacked out or cut off
 *  is not in the new file, and a canvas writes no metadata and no thumbnail of the old one. All in the picture's pixels. */

export type Point = { x: number; y: number };
export type Rect = { x: number; y: number; w: number; h: number };
export type Mark =
  | { type: "black"; rect: Rect }
  | { type: "box"; rect: Rect }
  | { type: "arrow"; from: Point; to: Point }
  | { type: "number"; at: Point }
  | { type: "text"; at: Point; text: string };
export interface Edit {
  crop: Rect | null;
  marks: Mark[];
}
export const NO_EDIT: Edit = { crop: null, marks: [] };
export const changed = (e: Edit) => !!e.crop || e.marks.length > 0;

const STRONG = "#e5222a";
/** The most pixels a new picture has on a side. */
const MOST = 8000;

export function rectOf(a: Point, b: Point): Rect {
  return { x: Math.min(a.x, b.x), y: Math.min(a.y, b.y), w: Math.abs(a.x - b.x), h: Math.abs(a.y - b.y) };
}

/** Which part of the picture the new one holds (whole pixels) and how large it is. */
export function plan(width: number, height: number, crop: Rect | null, shrink = 1) {
  const sx = crop ? Math.max(0, Math.min(width - 1, Math.round(crop.x))) : 0;
  const sy = crop ? Math.max(0, Math.min(height - 1, Math.round(crop.y))) : 0;
  const sw = crop ? Math.max(1, Math.min(width - sx, Math.round(crop.w))) : width;
  const sh = crop ? Math.max(1, Math.min(height - sy, Math.round(crop.h))) : height;
  const scale = Math.min(1, MOST / Math.max(sw, sh)) * shrink;
  return { sx, sy, sw, sh, scale, w: Math.max(1, Math.round(sw * scale)), h: Math.max(1, Math.round(sh * scale)) };
}

/** A black-out in whole pixels of the new picture, never smaller than what was drawn. When the picture is made smaller
 *  its neighbours are blends with what is inside, so two more pixels go on each side. */
export function blackRect(r: Rect, sx: number, sy: number, scale: number): Rect {
  const more = scale < 1 ? 2 : 0;
  const x = Math.floor((r.x - sx) * scale) - more;
  const y = Math.floor((r.y - sy) * scale) - more;
  return { x, y, w: Math.ceil((r.x + r.w - sx) * scale) + more - x, h: Math.ceil((r.y + r.h - sy) * scale) + more - y };
}

/** A JPEG keeps its picture in blocks of up to 16 pixels, and a block carries a trace of all that was in it: around a
 *  black-out of a JPEG, 18 more pixels go on each side (every block it touches, and two beyond), also when the picture
 *  was turned by its camera. */
export const coverBlocks = (marks: Mark[], jpeg: boolean): Mark[] =>
  jpeg ? marks.map((m) => (m.type === "black" ? { type: "black", rect: { x: m.rect.x - 18, y: m.rect.y - 18, w: m.rect.w + 36, h: m.rect.h + 36 } } : m)) : marks;

/** Line and letter sizes go with the size of the picture. */
export const unitOf = (width: number, height: number) => Math.max(2, Math.round(Math.max(width, height) / 400));

/** Everything that is drawn over the picture, in the new picture's pixels (`scale` and `sx, sy` from `plan`).
 *  Black-outs first, so that an arrow or a number may point at one. */
export function drawMarks(g: CanvasRenderingContext2D, marks: Mark[], sx: number, sy: number, scale: number, unit: number): void {
  const at = (p: Point) => ({ x: (p.x - sx) * scale, y: (p.y - sy) * scale });
  g.fillStyle = "#000000";
  for (const m of marks)
    if (m.type === "black") {
      const r = blackRect(m.rect, sx, sy, scale);
      g.fillRect(r.x, r.y, r.w, r.h);
    }
  let n = 0;
  g.lineCap = "round";
  g.lineJoin = "round";
  for (const m of marks) {
    g.strokeStyle = STRONG;
    g.fillStyle = STRONG;
    g.lineWidth = unit * 1.5;
    if (m.type === "box") {
      const p = at(m.rect);
      g.strokeRect(p.x, p.y, m.rect.w * scale, m.rect.h * scale);
    } else if (m.type === "arrow") {
      const [a, b] = [at(m.from), at(m.to)];
      const turn = Math.atan2(b.y - a.y, b.x - a.x);
      const head = unit * 6;
      g.beginPath();
      g.moveTo(a.x, a.y);
      g.lineTo(b.x - Math.cos(turn) * head * 0.6, b.y - Math.sin(turn) * head * 0.6);
      g.stroke();
      g.beginPath();
      g.moveTo(b.x, b.y);
      for (const side of [-0.45, 0.45]) g.lineTo(b.x - Math.cos(turn + side) * head, b.y - Math.sin(turn + side) * head);
      g.closePath();
      g.fill();
    } else if (m.type === "number") {
      const p = at(m.at);
      g.beginPath();
      g.arc(p.x, p.y, unit * 6, 0, Math.PI * 2);
      g.fill();
      g.fillStyle = "#ffffff";
      g.font = `bold ${unit * 7}px system-ui, sans-serif`;
      g.textAlign = "center";
      g.textBaseline = "middle";
      g.fillText(String(++n), p.x, p.y + unit * 0.4);
    } else if (m.type === "text") {
      const p = at(m.at);
      const size = unit * 8;
      g.font = `bold ${size}px system-ui, sans-serif`;
      g.textAlign = "left";
      g.textBaseline = "middle";
      g.fillStyle = "#ffffff";
      g.fillRect(p.x, p.y - size * 0.7, g.measureText(m.text).width + size * 0.6, size * 1.4);
      g.fillStyle = STRONG;
      g.fillText(m.text, p.x + size * 0.3, p.y);
    }
  }
}

/** The new picture: PNG, or JPEG for a photograph that was one; made smaller until it can be stored (10 MB). */
export async function render(source: ImageBitmap, edit: Edit, jpeg: boolean): Promise<Blob> {
  for (const [type, shrink] of [[jpeg ? "image/jpeg" : "image/png", 1], ["image/jpeg", 1], ["image/jpeg", 0.7], ["image/jpeg", 0.4]] as const) {
    const p = plan(source.width, source.height, edit.crop, shrink);
    const canvas = document.createElement("canvas");
    canvas.width = p.w;
    canvas.height = p.h;
    const g = canvas.getContext("2d")!;
    if (type === "image/jpeg") {
      g.fillStyle = "#ffffff"; // no see-through parts in a JPEG
      g.fillRect(0, 0, p.w, p.h);
    }
    g.drawImage(source, p.sx, p.sy, p.sw, p.sh, 0, 0, p.w, p.h);
    drawMarks(g, coverBlocks(edit.marks, jpeg), p.sx, p.sy, p.scale, unitOf(source.width, source.height) * p.scale);
    const blob = await new Promise<Blob | null>((done) => canvas.toBlob(done, type, 0.92));
    if (blob && blob.size <= 10 * 1024 * 1024) return blob;
  }
  throw new Error("The new picture is too large to store. Crop it first.");
}

const WORDS: Record<string, string> = {
  "this note": "this note still shows it",
  "this board": "this board still shows it",
  "was just added again": "the same picture was just added again and may not be saved yet (try again in ten minutes)",
};
/** Why the original stays, in words. */
export const usedByWords = (used: string[]) => used.map((u) => WORDS[u] ?? u).join("; ");
