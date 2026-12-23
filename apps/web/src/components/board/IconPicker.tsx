/** The icon search: an icon on its own, or the small icon inside a shape. The set is fetched when this opens. */
import { createElement, useMemo, useState, useSyncExternalStore } from "react";
import { snap, visibleBox } from "../../lib/board";
import { iconWords, recentIcons, rememberIcon, searchIcons, useIcons } from "../../lib/boardIcons";
import { inShareView } from "../../lib/shareView";
import type { LoadedBoard } from "./types";

/** What the icon is for: a new item, or these shapes. */
type For = { board: string; ids?: string[] };
let open: For | null = null;
const listeners = new Set<() => void>();
export function pickIcon(what: For | null): void {
  open = what;
  listeners.forEach((f) => f());
}
const subscribe = (f: () => void) => (listeners.add(f), () => void listeners.delete(f));

export function IconPicker({ board }: { board: LoadedBoard }) {
  const what = useSyncExternalStore(subscribe, () => open);
  return what && what.board === board.boardId ? <Dialog board={board} ids={what.ids} /> : null;
}

const SIZE: [number, number] = [80, 96];

function Dialog({ board, ids }: { board: LoadedBoard; ids?: string[] }) {
  const [q, setQ] = useState("");
  const icons = useIcons(true);
  const recent = useMemo(() => (inShareView ? [] : recentIcons()), []); // what was used before says something about other boards
  const found = icons ? searchIcons(q, icons.keys(), recent) : [];
  const has = ids && board.items.some((i) => ids.includes(i.id) && i.style.icon && i.style.shape !== "icon");

  const choose = (name: string) => {
    pickIcon(null);
    // a locked board's choice is not remembered outside it
    if (!board.meta.locked) rememberIcon(name);
    if (ids) return board.update(ids, (i) => ({ style: { ...i.style, icon: name } }));
    const seen = visibleBox(board.liveView.current, board.screen.w, board.screen.h);
    // beside what is there, not on top of the last one
    let x = snap(seen.x + seen.w / 2 - SIZE[0] / 2, board.gridSnap);
    const y = snap(seen.y + seen.h / 2 - SIZE[1] / 2, board.gridSnap);
    while (board.items.some((i) => i.x === x && i.y === y)) x += SIZE[0] + 20;
    board.add("shape", { x: 0, y: 0 }, { x, y, w: SIZE[0], h: SIZE[1], color: null, style: { shape: "icon", icon: name } });
    board.setEditing(null);
  };

  return (
    <div className="b-picker-backdrop" onPointerDown={() => pickIcon(null)}>
      <div className="card b-picker b-icon-picker" role="dialog" aria-label="Choose an icon" onPointerDown={(e) => e.stopPropagation()} onKeyDown={(e) => (e.stopPropagation(), e.key === "Escape" && pickIcon(null))}>
        <input className="input" autoFocus placeholder="Find an icon: database, person, mail…" aria-label="Find an icon" value={q} onChange={(e) => setQ(e.target.value)} onKeyDown={(e) => e.key === "Enter" && found[0] && choose(found[0])} />
        {!icons && <div className="faint">Loading the icons…</div>}
        {icons && !found.length && <div className="faint">No icon matches. Try another English word.</div>}
        <div className="b-icon-grid">
          {found.map((name) => (
            <button key={name} type="button" title={iconWords(name)} aria-label={iconWords(name)} onClick={() => choose(name)}>
              <svg viewBox="0 0 24 24" aria-hidden>
                {icons!.get(name)!.map(([tag, attrs], k) => createElement(tag, { ...attrs, key: k }))}
              </svg>
            </button>
          ))}
        </div>
        {has && (
          <button type="button" className="btn sm ghost" onClick={() => (pickIcon(null), board.update(ids!, (i) => ({ style: { ...i.style, icon: undefined } })))}>
            Remove the icon
          </button>
        )}
      </div>
    </div>
  );
}
