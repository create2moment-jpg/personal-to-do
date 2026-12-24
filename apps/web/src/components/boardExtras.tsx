import { keyHint } from "../lib/keymap";
import { ChevronDown, ChevronLeft, ChevronRight, ChevronUp, CircleDot, Search, X, LayoutGrid, MonitorSpeaker } from "lucide-react";
import { cx } from "../lib/util";
import { useEffect, useRef } from "react";
import { type Box, type BoardItem, type CardRef, bounds, fill, isBox, slides, toSvg, visibleBox } from "../lib/board";
import { apiFetch } from "../lib/bind";
import { boardDeck } from "../lib/boardPptx";
import { needIcons } from "../lib/boardIcons";

// ---------------------------------------------------------------- export (B-046)

const fileName = (title: string, ext: string) => `${title.replace(/[^\w -]+/g, "").trim() || "board"}.${ext}`;

function download(blob: Blob, name: string) {
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}

const dataUrl = (blob: Blob) =>
  new Promise<string>((ok, bad) => {
    const r = new FileReader();
    r.onload = () => ok(String(r.result));
    r.onerror = bad;
    r.readAsDataURL(blob);
  });

/** Board images as data URLs, so exported files carry them. */
export async function imageData(items: BoardItem[]): Promise<Record<string, string>> {
  const out: Record<string, string> = {};
  await Promise.all(
    items
      .filter((i) => i.kind === "image" && i.text)
      .map(async (i) => {
        try {
          const blob = await (await apiFetch(`/api/boards/files/${i.text}`)).blob();
          out[i.text] = await dataUrl(blob);
        } catch {
          /* left as a placeholder */
        }
      }),
  );
  return out;
}

export async function svgToPng(svg: string, want = 2, background: string | null = "#ffffff", type: "image/png" | "image/jpeg" = "image/png"): Promise<Blob> {
  const img = new Image();
  img.src = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
  await img.decode();
  const scale = Math.min(want, 16000 / Math.max(img.width, img.height), Math.sqrt(1e8 / (img.width * img.height || 1))); // a canvas has limits
  const canvas = document.createElement("canvas");
  canvas.width = Math.max(1, Math.round(img.width * scale));
  canvas.height = Math.max(1, Math.round(img.height * scale));
  const ctx = canvas.getContext("2d")!;
  if (background) {
    ctx.fillStyle = background;
    ctx.fillRect(0, 0, canvas.width, canvas.height);
  }
  ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
  return new Promise((ok, bad) => canvas.toBlob((b) => (b ? ok(b) : bad(new Error("could not make the picture"))), type, 0.92));
}

export async function exportSvg(items: BoardItem[], refs: Record<string, CardRef>, title: string) {
  await needIcons(items);
  download(new Blob([toSvg(items, refs, title, { images: await imageData(items) })], { type: "image/svg+xml" }), fileName(title, "svg"));
}

/** The whole board as a PNG (2× for sharp text). */
export async function exportPng(items: BoardItem[], refs: Record<string, CardRef>, title: string) {
  await needIcons(items);
  download(await svgToPng(toSvg(items, refs, title, { images: await imageData(items) })), fileName(title, "png"));
}

/** A picture of part of the board on the clipboard, drawn like the export (2×). Where the browser refuses, `file` saves it instead. */
export async function copyPicture(items: BoardItem[], refs: Record<string, CardRef>, title: string, box: Box | undefined, background?: string): Promise<{ copied: true } | { copied: false; file: () => void }> {
  const png = (async () => (await needIcons(items), svgToPng(toSvg(items, refs, title, { box, background, images: await imageData(items) }))))();
  png.catch(() => undefined); // reported below
  try {
    // the promise itself goes in: some browsers allow the clipboard only right at the key press
    await navigator.clipboard.write([new ClipboardItem({ "image/png": png })]);
    return { copied: true };
  } catch {
    const blob = await png;
    return { copied: false, file: () => download(blob, fileName(title, "png")) };
  }
}

/** PowerPoint: real text, shapes and tables, written by this computer's server; nothing goes out. */
export async function exportPptx(items: BoardItem[], refs: Record<string, CardRef>, title: string, withNotes = false) {
  await needIcons(items);
  const deck = boardDeck(items, refs, title, withNotes);
  // icons go along as small pictures
  for (const el of deck.slides.flatMap((s) => s.items)) {
    if (el.type !== "picture" || !el.svg) continue;
    el.data = await dataUrl(await svgToPng(el.svg, 1, null));
    delete el.svg;
  }
  const res = await apiFetch("/api/board-export/pptx", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(deck) });
  if (!res.ok) throw new Error(res.status === 422 ? "the board holds more than a presentation can take" : `the server answered ${res.status}`);
  download(await res.blob(), fileName(title, "pptx"));
}

/** The print page: one landscape page per frame (or the whole board), each scaled to fit. */
export function printHtml(items: BoardItem[], refs: Record<string, CardRef>, title: string, images: Record<string, string> = {}, withNotes = false): string {
  const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
  const all = slides(items);
  const shown = all.filter((s) => !s.skip);
  const pages = shown.map((s) => {
    const svg = toSvg(items, refs, s.title || title, { box: s, images });
    const notes = withNotes ? items.find((i) => i.id === s.id)?.style.notes : undefined;
    const under = typeof notes === "string" && notes.trim() ? `<p>${esc(notes)}</p>` : "";
    return `<section class="page${under ? " noted" : ""}">${s.title ? `<h2>${esc(s.title)}</h2>` : ""}<img alt="${esc(s.title || title)}" src="data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}">${under}</section>`;
  });
  return `<!doctype html><html><head><meta charset="utf-8"><title>${esc(title)}</title><style>
@page { size: A4 landscape; margin: 10mm; }
html, body { margin: 0; font-family: Inter, system-ui, sans-serif; }
.page { height: 185mm; display: flex; flex-direction: column; break-after: page; page-break-after: always; }
.page:last-child { break-after: auto; page-break-after: auto; }
h2 { margin: 0 0 4mm; font-size: 14pt; }
img { flex: 1; min-height: 0; width: 100%; object-fit: contain; }
/* with notes the page is as long as they are: they go on to further sheets */
.page.noted { display: block; height: auto; }
.page.noted img { display: block; height: 120mm; }
p { margin: 4mm 0 0; white-space: pre-wrap; overflow-wrap: anywhere; font-size: 10pt; line-height: 1.4; }
</style></head><body>${pages.join("")}</body></html>`;
}

/** Opens the system print dialog; "Save as PDF" there gives one page per frame. */
export async function exportPdf(items: BoardItem[], refs: Record<string, CardRef>, title: string, withNotes = false) {
  await needIcons(items);
  const all = slides(items);
  if (all.length && all.every((s) => s.skip)) throw new Error("every slide is skipped. Open the slide list and take one back in");
  const frame = document.createElement("iframe");
  frame.setAttribute("aria-hidden", "true");
  frame.style.cssText = "position:fixed;right:0;bottom:0;width:0;height:0;border:0";
  document.body.appendChild(frame);
  const doc = frame.contentDocument!;
  doc.open();
  doc.write(printHtml(items, refs, title, await imageData(items), withNotes));
  doc.close();
  await Promise.all([...doc.images].map((i) => i.decode().catch(() => undefined)));
  frame.contentWindow!.focus();
  frame.contentWindow!.print();
  setTimeout(() => frame.remove(), 60_000);
}

// ---------------------------------------------------------------- minimap (B-047)

const MAP_W = 180;
const MAP_H = 120;

/** The whole board in miniature; the box is what the screen shows. Click or drag to move there. */
export function Minimap({ items, vp, screen, onCenter, follow }: { items: BoardItem[]; vp: { x: number; y: number; zoom: number }; screen: { w: number; h: number }; onCenter: (wx: number, wy: number) => void; /** Calls back while the view moves between two renders. */ follow?: (paint: (vp: { x: number; y: number; zoom: number }) => void) => () => void }) {
  const view = useRef<SVGRectElement>(null);
  const place = useRef<(vp: { x: number; y: number; zoom: number }) => void>(() => undefined);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  useEffect(() => follow?.((v) => place.current(v)), []);
  const seen = visibleBox(vp, screen.w, screen.h);
  const bb = bounds(items);
  if (!bb) return null;
  // The frame comes from the items only. Including the visible box made the frame move with every click, so clicking
  // one spot again went somewhere else (and farther each time). Now one spot is always the same place on the board.
  const world: Box = bb;
  const pad = Math.max(world.w, world.h, 200) * 0.1;
  const w = { x: world.x - pad, y: world.y - pad, w: world.w + pad * 2, h: world.h + pad * 2 };
  const k = Math.min(MAP_W / w.w, MAP_H / w.h);
  const ox = (MAP_W - w.w * k) / 2;
  const oy = (MAP_H - w.h * k) / 2;
  const sx = (x: number) => ox + (x - w.x) * k;
  const sy = (y: number) => oy + (y - w.y) * k;
  place.current = (v) => {
    const s = visibleBox(v, screen.w, screen.h);
    for (const [name, n] of [["x", sx(s.x)], ["y", sy(s.y)], ["width", s.w * k], ["height", s.h * k]] as const) view.current?.setAttribute(name, String(n));
  };
  const go = (e: React.PointerEvent<SVGSVGElement>) => {
    const r = e.currentTarget.getBoundingClientRect();
    onCenter(w.x + (e.clientX - r.left - ox) / k, w.y + (e.clientY - r.top - oy) / k);
  };
  return (
    <svg
      className="b-minimap"
      width={MAP_W}
      height={MAP_H}
      role="img"
      aria-label="Minimap"
      onPointerDown={(e) => {
        e.stopPropagation();
        e.currentTarget.setPointerCapture(e.pointerId);
        go(e);
      }}
      onPointerMove={(e) => e.buttons === 1 && go(e)}
    >
      {items
        .filter(isBox)
        .map((i) => (
          <rect
            key={i.id}
            x={sx(i.x)}
            y={sy(i.y)}
            width={Math.max(1, i.w * k)}
            height={Math.max(1, i.h * k)}
            rx={1}
            fill={i.kind === "frame" ? "none" : i.kind === "sticky" ? fill(i.color) : "var(--text-3)"}
            stroke={i.kind === "frame" ? "var(--text-3)" : "none"}
            opacity={i.kind === "sticky" || i.kind === "frame" ? 0.9 : 0.5}
          />
        ))}
      <rect ref={view} className="b-minimap-view" x={sx(seen.x)} y={sy(seen.y)} width={seen.w * k} height={seen.h * k} />
    </svg>
  );
}

// ---------------------------------------------------------------- find (B-047)

export function FindBar({ query, onQuery, count, index, onStep, onClose }: { query: string; onQuery: (q: string) => void; count: number; index: number; onStep: (d: 1 | -1) => void; onClose: () => void }) {
  const input = useRef<HTMLInputElement>(null);
  useEffect(() => input.current?.select(), []);
  return (
    <div className="b-find" role="search" onPointerDown={(e) => e.stopPropagation()}>
      <Search size={14} />
      <input
        ref={input}
        className="b-find-input"
        aria-label="Find on this board"
        placeholder="Find on this board"
        value={query}
        onChange={(e) => onQuery(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Enter") onStep(e.shiftKey ? -1 : 1);
          else if (e.key === "Escape") onClose();
          else return;
          e.preventDefault();
        }}
      />
      <span className="b-find-count" aria-live="polite">
        {query.trim() ? (count ? `${index + 1} of ${count}` : "No matches") : ""}
      </span>
      <button className="btn icon sm ghost" aria-label="Previous match" disabled={!count} onClick={() => onStep(-1)}>
        <ChevronUp />
      </button>
      <button className="btn icon sm ghost" aria-label="Next match" disabled={!count} onClick={() => onStep(1)}>
        <ChevronDown />
      </button>
      <button className="btn icon sm ghost" aria-label="Close find" onClick={onClose}>
        <X />
      </button>
    </div>
  );
}

// ---------------------------------------------------------------- present (B-046)

export function PresentBar({ index, total, title, step, steps, atStart, atEnd, pointer, onPointer, onStep, onExit, overview, onOverview, onPresenter }: {
  index: number | null; total: number; title: string; step: number; steps: number; atStart: boolean; atEnd: boolean; pointer: boolean;
  onPointer: () => void; onStep: (d: 1 | -1) => void; onExit: () => void; overview: boolean; onOverview: () => void; onPresenter: () => void;
}) {
  return (
    // a click with the mouse leaves the focus where it was: the space bar goes on showing the next step
    <div className="b-present-bar" role="toolbar" aria-label="Presentation" onPointerDown={(e) => e.stopPropagation()} onMouseDown={(e) => e.preventDefault()}>
      <button className="btn icon sm ghost" aria-label={steps ? "Back" : "Previous slide"} disabled={atStart} onClick={() => onStep(-1)}>
        <ChevronLeft />
      </button>
      <span className="b-present-pos" aria-live="polite">
        {index === null ? "Skipped" : `${index + 1} / ${total}`}
        {title ? ` · ${title}` : ""}
      </span>
      {steps > 0 && (
        <span className="b-present-step" aria-live="polite">
          Step {step} of {steps}
        </span>
      )}
      <button className="btn icon sm ghost" aria-label={steps ? "Next" : "Next slide"} disabled={atEnd} onClick={() => onStep(1)}>
        <ChevronRight />
      </button>
      <button className={cx("btn icon sm ghost", pointer && "on")} aria-label="Pointer" aria-pressed={pointer} title={`Pointer${keyHint("present.pointer")}: press for on and off, or hold it. Drag to draw a line that fades`} onClick={onPointer}>
        <CircleDot />
      </button>
      <button className={cx("btn icon sm ghost", overview && "on")} aria-label="All slides" aria-pressed={overview} title={`All slides${keyHint("present.grid")}. Or type a slide number and press Enter`} onClick={onOverview}>
        <LayoutGrid />
      </button>
      <button className="btn icon sm ghost" aria-label="Presenter window" title={`Presenter window${keyHint("present.presenter")}: your notes, the next slide and the time. F for full screen again`} onClick={onPresenter}>
        <MonitorSpeaker />
      </button>
      <button className="btn sm ghost" onClick={onExit}>
        Exit
      </button>
    </div>
  );
}
