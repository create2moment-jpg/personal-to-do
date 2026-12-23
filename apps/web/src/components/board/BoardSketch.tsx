import { memo } from "react";
import { fill, type SketchItem } from "../../lib/board";
import { cx } from "../../lib/util";

/** A board drawn small from its own items: boxes, lines and ink in their colours, grey strokes where words are.
 *  Colours go through CSS, so one sketch serves the light and the dark look. */
export const BoardSketch = memo(function BoardSketch({ items }: { items: SketchItem[] }) {
  if (!items.length) return <span className="bs-empty">Empty board</span>;
  const xs: number[] = [];
  const ys: number[] = [];
  for (const i of items) {
    if (i.p) {
      xs.push(i.p[0]!, i.p[2]!);
      ys.push(i.p[1]!, i.p[3]!);
    } else {
      xs.push(i.x!, i.x! + i.w!);
      ys.push(i.y!, i.y! + i.h!);
    }
  }
  // at least this much is shown, so one sticky does not fill the whole picture
  const w = Math.max(Math.max(...xs) - Math.min(...xs), 640);
  const h = Math.max(Math.max(...ys) - Math.min(...ys), 400);
  const cxm = (Math.max(...xs) + Math.min(...xs)) / 2;
  const cym = (Math.max(...ys) + Math.min(...ys)) / 2;
  const pad = Math.max(w, h) * 0.04;
  return (
    <svg className="bs" viewBox={`${cxm - w / 2 - pad} ${cym - h / 2 - pad} ${w + 2 * pad} ${h + 2 * pad}`} aria-hidden="true" focusable="false">
      {items.map((i, n) => (
        <Shape key={n} i={i} />
      ))}
    </svg>
  );
});

function Words({ i, top }: { i: SketchItem; top?: boolean }) {
  if (!i.n) return null;
  const [x, y, w, h] = [i.x!, i.y!, i.w!, i.h!];
  const bar = Math.max(4, Math.min(14, h / 9));
  const from = top ? y + bar : y + h / 2 - (i.n * bar * 1.8) / 2;
  return (
    <>
      {Array.from({ length: i.n }, (_, k) => (
        <rect key={k} className="bs-word" x={x + w * 0.14} y={from + k * bar * 1.8} width={w * (k === i.n! - 1 ? 0.45 : 0.72)} height={bar} rx={bar / 2} />
      ))}
    </>
  );
}

function Shape({ i }: { i: SketchItem }) {
  if (i.k === "line") return <line className="bs-line" x1={i.p![0]} y1={i.p![1]} x2={i.p![2]} y2={i.p![3]} />;
  const [x, y, w, h] = [i.x!, i.y!, i.w!, i.h!];
  if (i.k === "drawing")
    return (
      <polyline
        className={cx("bs-ink", !i.c && "plain")}
        transform={`translate(${x} ${y}) scale(${w / (i.vw || w || 1)} ${h / (i.vh || h || 1)})`}
        points={i.d}
        style={i.c ? { stroke: i.c } : undefined}
      />
    );
  if (i.k === "text") return <Words i={i} />;
  const style = { ["--fill" as string]: fill(i.c ?? null, i.k === "shape" ? "white" : i.k === "sticky" ? "yellow" : i.k === "card" ? "blue" : "gray") };
  return (
    <g style={style}>
      {i.k === "shape" && i.s === "ellipse" ? (
        <ellipse className="bs-box" cx={x + w / 2} cy={y + h / 2} rx={w / 2} ry={h / 2} />
      ) : i.k === "shape" && i.s === "diamond" ? (
        <path className="bs-box" d={`M${x + w / 2} ${y}L${x + w} ${y + h / 2}L${x + w / 2} ${y + h}L${x} ${y + h / 2}Z`} />
      ) : (
        <rect className={cx("bs-box", i.k)} x={x} y={y} width={w} height={h} rx={i.k === "sticky" ? 4 : 10} />
      )}
      {i.k === "image" && <path className="bs-image" d={`M${x + w * 0.1} ${y + h * 0.85}L${x + w * 0.38} ${y + h * 0.45}L${x + w * 0.55} ${y + h * 0.66}L${x + w * 0.68} ${y + h * 0.52}L${x + w * 0.9} ${y + h * 0.85}Z`} />}
      {i.k === "table" && <path className="bs-grid" d={`M${x} ${y + h / 3}h${w}M${x} ${y + (2 * h) / 3}h${w}M${x + w / 2} ${y}v${h}`} />}
      {i.k !== "table" && <Words i={i} top={i.k === "frame"} />}
    </g>
  );
}
