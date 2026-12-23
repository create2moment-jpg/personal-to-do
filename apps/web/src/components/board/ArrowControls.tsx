import { ArrowLeft, ArrowRight, CornerDownRight, MoveUpRight, Spline } from "lucide-react";
import type { BoardItem } from "../../lib/board";
import { arrowLook, LINE_COLORS, ROUTES, WIDTHS } from "../../lib/boardArrows";
import { cx } from "../../lib/util";

const ROUTE = { straight: ["Straight", MoveUpRight], elbow: ["Elbow", CornerDownRight], curved: ["Curved", Spline] } as const;

/** How the selected arrows look: route, heads, line and colour. */
export function ArrowControls({ arrows, onStyle }: { arrows: BoardItem[]; onStyle: (patch: BoardItem["style"]) => void }) {
  const first = arrows[0]!;
  const look = arrowLook(first);
  /** A fitted arrow has no route picked by hand; picking one ends the fitting. */
  const route = first.style.fit ? null : (ROUTES.find((r) => r === first.style.route) ?? "straight");
  const toggle = (label: string, on: boolean, patch: BoardItem["style"], icon: React.ReactNode) => (
    <button key={label} className={cx("btn icon sm ghost", on && "on")} aria-label={label} title={label} aria-pressed={on} onClick={() => onStyle(patch)}>
      {icon}
    </button>
  );
  const line = (width: number, dash?: string) => (
    <svg viewBox="0 0 16 16" aria-hidden>
      <line x1="1" y1="8" x2="15" y2="8" stroke="currentColor" strokeWidth={width} strokeDasharray={dash} />
    </svg>
  );
  return (
    <>
      {ROUTES.map((r) => {
        const [label, Icon] = ROUTE[r];
        return toggle(`${label} arrow`, route === r, { route: r === "straight" ? undefined : r, fit: undefined }, <Icon />);
      })}
      <span className="b-sep" />
      {toggle("Arrowhead at the start", look.start, { start: look.start ? undefined : "arrow" }, <ArrowLeft />)}
      {toggle("Arrowhead at the end", look.end, { end: look.end ? "none" : "arrow" }, <ArrowRight />)}
      <span className="b-sep" />
      {WIDTHS.map(([w, label]) => toggle(`${label} line`, look.width === w, { stroke: w === 2 ? undefined : w }, line(w)))}
      {toggle("Dashed line", !!look.dash, { line: look.dash ? undefined : "dashed" }, line(2, "3 2.5"))}
      <span className="b-sep" />
      <button className={cx("b-swatch", !look.color && "on")} style={{ background: "var(--text-2)" }} aria-label="Arrow colour gray" aria-pressed={!look.color} onClick={() => onStyle({ lineColor: undefined })} />
      {Object.entries(LINE_COLORS).map(([name, hex]) => (
        <button key={name} className={cx("b-swatch", look.color === hex && "on")} style={{ background: hex }} aria-label={`Arrow colour ${name}`} aria-pressed={look.color === hex} onClick={() => onStyle({ lineColor: name })} />
      ))}
    </>
  );
}
