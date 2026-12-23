import { ChevronLeft, ChevronRight, ListOrdered } from "lucide-react";
import { type KeyboardEvent, useEffect, useLayoutEffect, useRef } from "react";
import type { BoardItem } from "../../../lib/board";
import { itemLabel } from "../../../lib/boardKeys";
import { clearSteps, giveNext, moveStep, propose, sequence, toggleAlways, toggleTogether, unitsOf } from "../../../lib/boardSteps";
import { cx } from "../../../lib/util";
import { useFollowView } from "../useLiveView";
import type { LoadedBoard } from "../types";
import "../../../styles/board-steps.css";

/** The order of one slide's steps being set: which frame, the item chosen for the buttons, and the one the next click comes after. */
export interface StepsOpen {
  frame: string;
  pick: string | null;
  after: string | null;
}

/** The button in the selection toolbar of a frame. */
export function StepsButton({ board, frame }: { board: LoadedBoard; frame: BoardItem }) {
  return (
    <button className="btn sm ghost" title="Steps: show this slide's items one after another while presenting" onClick={() => board.setSteps({ frame: frame.id, pick: null, after: null })}>
      <ListOrdered /> Steps
    </button>
  );
}

/** Keys on these buttons are theirs: the board would move the frame with an arrow key and swallow the space bar. */
const ownKeys = (e: KeyboardEvent) => {
  if (e.key !== "Escape" && !e.ctrlKey && !e.metaKey) e.stopPropagation();
};

function read(board: LoadedBoard, open: StepsOpen) {
  const units = unitsOf(board.items, open.frame);
  const seq = sequence(units);
  const unit = units.find((u) => !!open.pick && u.ids.includes(open.pick));
  return { units, seq, unit, at: unit ? seq.findIndex((s) => s.includes(unit)) : -1 };
}

/** The toolbar above the frame while its steps are set (in place of the selection toolbar). */
export function StepsBar({ board }: { board: LoadedBoard }) {
  const { items, sel, steps, setSteps, commit, announce, liveView, vp, voting, presenting } = board;
  const frame = items.find((i) => i.id === steps?.frame);
  // selecting anything else, presenting or voting ends it
  const stays = !!frame && sel.size === 1 && sel.has(frame.id) && !voting && presenting === null;
  useEffect(() => {
    if (!stays) setSteps(null);
  }, [stays]);
  const size = useRef({ w: 420, h: 68 });
  /** Above the frame's title; below the frame when there is no room, and always all of it on the canvas. */
  const at = (v: typeof vp) => {
    if (!frame) return { left: 0, top: 0 };
    const { screen } = liveView;
    const { w, h } = size.current;
    const above = frame.y * v.zoom + v.y - 30 * v.zoom - h - 8;
    const below = (frame.y + frame.h) * v.zoom + v.y + 12;
    return {
      left: Math.max(8, Math.min(frame.x * v.zoom + v.x, screen.w - w - 12)),
      top: above >= 8 ? above : below + h <= screen.h - 8 ? below : 8,
    };
  };
  const bar = useFollowView<HTMLDivElement>(liveView, at);
  useLayoutEffect(() => {
    const el = bar.current;
    if (!el) return;
    size.current = { w: el.offsetWidth, h: el.offsetHeight };
    const p = at(liveView.current);
    Object.assign(el.style, { left: `${p.left}px`, top: `${p.top}px` });
  });
  if (!steps || !frame || !stays) return null;
  const { units, seq, unit, at: n } = read(board, steps);
  const change = (next: BoardItem[] | null, open: Partial<StepsOpen> = {}) => {
    setSteps({ ...steps, ...open });
    if (next) commit(next);
  };
  const shared = n >= 0 && seq[n]!.length > 1;
  const alone = n >= 0 && !shared;
  return (
    <div ref={bar} className="b-toolbar b-steps-bar" role="toolbar" aria-label="Steps" style={at(vp)} onPointerDown={(e) => e.stopPropagation()} onKeyDown={ownKeys}>
      {!seq.length ? (
        <>
          <button
            className="btn sm primary"
            disabled={!units.length}
            onClick={() => {
              const next = propose(items, frame.id);
              if (!next) return;
              change(next, { pick: null, after: null });
              announce("Shown one by one. Numbers at the items give the order.");
            }}
          >
            <ListOrdered /> Show one by one
          </button>
          <span className="b-steps-hint">{units.length ? "Everything on this slide is shown at once now." : "Put something on this frame first."}</span>
        </>
      ) : (
        <>
          <button className={cx("btn sm ghost", shared && "on")} aria-pressed={shared} disabled={n < 0 || (n === 0 && !shared)} onClick={() => change(toggleTogether(items, frame.id, steps.pick!), { after: steps.pick })}>
            Together with the one before
          </button>
          <button
            className={cx("btn sm ghost", unit && n < 0 && "on")}
            aria-pressed={!!unit && n < 0}
            disabled={!unit}
            title="Shown from the start, without a click"
            onClick={() => change(toggleAlways(items, frame.id, steps.pick!), { after: n < 0 ? steps.pick : (seq[n - 1]?.[0]?.ids[0] ?? null) })}
          >
            Always there
          </button>
          <span className="b-sep" />
          <button className="btn icon sm ghost" aria-label="Show earlier" title="One step earlier" disabled={n < 0 || (n === 0 && alone)} onClick={() => change(moveStep(items, frame.id, steps.pick!, -1), { after: steps.pick })}>
            <ChevronLeft />
          </button>
          <button className="btn icon sm ghost" aria-label="Show later" title="One step later" disabled={n < 0 || (n === seq.length - 1 && alone)} onClick={() => change(moveStep(items, frame.id, steps.pick!, 1), { after: steps.pick })}>
            <ChevronRight />
          </button>
          <span className="b-sep" />
          <button
            className="btn sm ghost"
            title="Take the steps away: the slide is shown complete"
            onClick={() => {
              change(clearSteps(items, frame.id), { pick: null, after: null });
              announce("This slide is shown all at once.");
            }}
          >
            Show all at once
          </button>
        </>
      )}
      <button className="btn sm ghost" onClick={() => setSteps(null)}>
        Done
      </button>
      {seq.length > 0 && <span className="b-steps-hint b-steps-how">Click items in the order you want · click a number to choose it without moving it</span>}
    </div>
  );
}

/** Numbers at the items while the order is set; a click on an item gives it the next one. Drawn in board coordinates. */
export function StepsLayer({ board }: { board: LoadedBoard }) {
  const { items, steps, setSteps, commit, announce, vp, refs } = board;
  if (!steps) return null;
  const { units, seq } = read(board, steps);
  if (!seq.length) return null; // nothing is shown one by one yet: the toolbar offers to
  const byId = new Map(items.map((i) => [i.id, i]));
  const k = 1 / vp.zoom;
  return (
    <div className="b-steps-layer" onKeyDown={ownKeys}>
      {units.map((u) => {
        const n = seq.findIndex((s) => s.includes(u));
        const picked = !!steps.pick && u.ids.includes(steps.pick);
        const members = u.ids.map((id) => byId.get(id)!).sort((a, b) => a.z - b.z);
        const name = `${itemLabel(members[0]!, refs)}${members.length > 1 ? ` and ${members.length - 1} more` : ""}`;
        const give = () => {
          setSteps({ frame: steps.frame, pick: u.ids[0]!, after: u.ids[0]! });
          const next = giveNext(items, steps.frame, u.ids[0]!, steps.after);
          if (!next) return;
          commit(next);
          const now = sequence(unitsOf(next, steps.frame));
          announce(`${name}: step ${now.findIndex((s) => s.some((x) => x.ids[0] === u.ids[0])) + 1} of ${now.length}`);
        };
        return (
          <div key={u.key}>
            {members.map((m) => {
              // an arrow on its own has no box of its own: the one between its two places
              const b = m.kind === "connector" ? u.box : m;
              return (
                <div
                  key={m.id}
                  className={cx("b-steps-hit", picked && "picked")}
                  data-step-item={m.id}
                  style={{ left: b.x, top: b.y, width: Math.max(b.w, 16 * k), height: Math.max(b.h, 16 * k), zIndex: 8, outlineWidth: 2 * k }}
                  onPointerDown={(e) => e.button === 0 && e.stopPropagation()}
                  onDoubleClick={(e) => e.stopPropagation()}
                  onClick={give}
                />
              );
            })}
            <button
              className={cx("b-step-no", n < 0 && "none", picked && "picked")}
              style={{ left: u.box.x, top: u.box.y, transform: `translate(-50%, -50%) scale(${k})` }}
              aria-label={n < 0 ? `Always there: ${name}` : `Step ${n + 1}: ${name}`}
              aria-pressed={picked}
              onPointerDown={(e) => e.stopPropagation()}
              onDoubleClick={(e) => e.stopPropagation()}
              onClick={() => setSteps({ frame: steps.frame, pick: u.ids[0]!, after: n < 0 ? steps.after : u.ids[0]! })}
            >
              {n < 0 ? "–" : n + 1}
            </button>
          </div>
        );
      })}
    </div>
  );
}
