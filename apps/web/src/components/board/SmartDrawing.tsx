import { useLayoutEffect, useRef } from "react";
import { type BoardItem, bounds, isBox } from "../../lib/board";
import { arrowShape, type ArrowShape } from "../../lib/boardArrows";
import { moreShapeOf, outlinePaths } from "../../lib/boardShapes";
import { useFollowView } from "./useLiveView";
import type { LoadedBoard } from "./types";
import type { Proposal } from "./useSmart";

/** The arrows the preview would draw otherwise, each with its new line. */
export function replacedArrows(items: BoardItem[], proposal: Proposal): Map<string, ArrowShape> {
  const now = new Map(items.map((i) => [i.id, i]));
  const next = new Map(proposal.next.map((i) => [i.id, i]));
  const out = new Map<string, ArrowShape>();
  for (const c of proposal.next) {
    if (c.kind !== "connector") continue;
    const shape = arrowShape(c, next);
    const was = now.get(c.id);
    if (shape && was && shape.d !== arrowShape(was, now)?.d) out.set(c.id, shape);
  }
  return out;
}

/** The preview, drawn in board coordinates: where the boxes would stand and how the arrows would run. */
export function SmartGhost({ proposal, arrows }: { proposal: Proposal; arrows: Map<string, ArrowShape> }) {
  return (
    <g className="b-ghost">
      {proposal.changed.filter(isBox).map((i) =>
        moreShapeOf(i) ? (
          <path key={i.id} d={outlinePaths(moreShapeOf(i)!, i.w, i.h, i.x, i.y).d} />
        ) : i.kind === "shape" && i.style.shape === "ellipse" ? (
          <ellipse key={i.id} cx={i.x + i.w / 2} cy={i.y + i.h / 2} rx={i.w / 2} ry={i.h / 2} />
        ) : i.kind === "shape" && i.style.shape === "diamond" ? (
          <path key={i.id} d={`M${i.x + i.w / 2},${i.y} l${i.w / 2},${i.h / 2} l${-i.w / 2},${i.h / 2} l${-i.w / 2},${-i.h / 2} z`} />
        ) : (
          <rect key={i.id} x={i.x} y={i.y} width={i.w} height={i.h} rx={6} />
        ),
      )}
      {proposal.next.map((c) => {
        const shape = arrows.get(c.id);
        return shape && <path key={c.id} className="b-ghost-arrow" d={shape.d} markerEnd={c.style.end === "none" ? undefined : "url(#b-arrow-ghost)"} />;
      })}
    </g>
  );
}

const GAP = 14;
/** One small chip beside the items it is about: the words, Apply and No. */
export function SmartChip({ board }: { board: LoadedBoard }) {
  const { proposal, liveView, vp, sel, items } = board;
  const box = useRef({ w: 260, h: 40 });
  const area = (() => {
    if (!proposal) return null;
    const ids = new Set(proposal.changed.map((i) => i.id));
    const byId = new Map(items.map((i) => [i.id, i]));
    // where the items are and where they would be; for an arrow, the line it would take
    const next = new Map(proposal.next.map((i) => [i.id, i]));
    const points = proposal.changed.filter((i) => i.kind === "connector").flatMap((c) => {
      const s = arrowShape(c, next);
      return s ? [s.from, s.to, s.mid].map((p) => ({ ...c, kind: "sticky" as const, ...p, w: 0, h: 0 })) : [];
    });
    return bounds([...[...ids].flatMap((id) => byId.get(id) ?? []).filter(isBox), ...proposal.changed.filter(isBox), ...points]);
  })();
  const place = (v: typeof vp) => {
    if (!area) return { left: 0, top: 0 };
    const { screen } = liveView;
    const { w, h } = box.current;
    const [x0, y0, x1, y1] = [area.x * v.zoom + v.x, area.y * v.zoom + v.y, (area.x + area.w) * v.zoom + v.x, (area.y + area.h) * v.zoom + v.y];
    const bar = sel.size > 0; // the selection's toolbar stands above it, its handles and dots below
    const narrow = screen.w <= 860; // tools and zoom lie along the bottom there
    const low = screen.h - (narrow ? 190 : 56) - h;
    const centred = Math.max(8, Math.min((x0 + x1) / 2 - w / 2, screen.w - w - 8));
    const below = y1 + (bar ? 36 : GAP);
    if (below <= low && below >= 8) return { left: centred, top: below };
    const above = y0 - h - (bar ? 64 : GAP);
    if (above >= 8 && above <= low) return { left: centred, top: above };
    const middle = Math.max(8, Math.min((y0 + y1) / 2 - h / 2, low));
    if (x1 + GAP + w <= screen.w - 8) return { left: Math.max(8, x1 + GAP), top: middle };
    if (x0 - GAP - w >= (narrow ? 8 : 64)) return { left: x0 - GAP - w, top: middle };
    return { left: centred, top: low };
  };
  const chip = useFollowView<HTMLDivElement>(liveView, place);
  useLayoutEffect(() => {
    const el = chip.current;
    if (!el) return;
    box.current = { w: el.offsetWidth, h: el.offsetHeight };
    const p = place(liveView.current);
    Object.assign(el.style, { left: `${p.left}px`, top: `${p.top}px` });
  });
  if (!proposal) return null;
  const asked = proposal.kind !== "suggestion";
  return (
    <div ref={chip} className="b-smart-chip" role="group" aria-label="Smart drawing" style={place(vp)} onMouseDown={(e) => e.preventDefault()} onPointerDown={(e) => e.stopPropagation()} onDoubleClick={(e) => e.stopPropagation()}>
      <span>{proposal.text}</span>
      <button className="btn sm primary" aria-keyshortcuts={proposal.tab ? "Tab" : undefined} title={proposal.tab ? "Apply (Tab)" : "Apply"} onClick={proposal.apply}>
        Apply {proposal.tab && <kbd aria-hidden>Tab</kbd>}
      </button>
      <button className="btn sm ghost" aria-keyshortcuts="Escape" title={asked ? "Cancel (Esc)" : "No (Esc)"} onClick={proposal.dismiss}>
        {asked ? "Cancel" : "No"}
      </button>
    </div>
  );
}
