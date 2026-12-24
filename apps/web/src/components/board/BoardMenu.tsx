import { keyLabel } from "../../lib/keymap";
import { Fragment, useEffect, useLayoutEffect, useRef, useState } from "react";
import { lookOf } from "../../lib/boardLook";
import { pictureOf, SLIDE_BACKGROUND } from "../../lib/boardPicture";
import { canChangeType, typeOf, TYPES } from "../../lib/boardType";
import { ConfirmDialog } from "../ConfirmDialog";
import type { LoadedBoard } from "./types";
import { copiedLook } from "./useBoardActions";

/** `gap`: a line above, where a new kind of action starts. */
export type MenuEntry = { label: string; keys?: string; run: () => void; disabled?: boolean; gap?: boolean };

/** The right-click menu of what is selected, and the question a locked board asks first. */
export function BoardMenu({ board }: { board: LoadedBoard }) {
  const { menu, setMenu, leaving, setLeaving, items, sel } = board;
  const entries: MenuEntry[] = [];
  if (menu && pictureOf(items, sel)) {
    entries.push({ label: "Copy as picture", keys: "Ctrl+Shift+C", run: () => board.copyAsPicture() });
    entries.push({ label: "Copy as picture, slide background", run: () => board.copyAsPicture(SLIDE_BACKGROUND) });
  }
  const chosen = menu ? items.filter((i) => sel.has(i.id) && i.kind !== "comment") : [];
  if (chosen.length) {
    const one = chosen.length === 1 ? chosen[0]! : null;
    entries.push({ label: "Copy look", keys: keyLabel("board.copy-look") || undefined, run: board.copyLook, disabled: !one || !lookOf(one), gap: true });
    entries.push({ label: "Paste look", keys: keyLabel("board.paste-look") || undefined, run: board.pasteLook, disabled: !copiedLook });
    const changing = chosen.filter(canChangeType);
    TYPES.filter(([to]) => changing.some((i) => typeOf(i) !== to)).forEach(([to, name], n) => entries.push({ label: `Change to ${name.toLowerCase()}`, run: () => board.changeTypeOfSelected(to), gap: n === 0 }));
  }
  return (
    <>
      {menu && entries.length > 0 && <Menu at={menu} entries={entries} onClose={() => setMenu(null)} />}
      <ConfirmDialog
        open={!!leaving}
        title="Copy from a locked board?"
        confirmLabel="Copy"
        onClose={() => setLeaving(null)}
        onConfirm={() => {
          leaving?.();
          setLeaving(null);
        }}
      >
        The copy holds this board&apos;s text unencrypted: anything that can read your clipboard or the file can read it.
      </ConfirmDialog>
    </>
  );
}

function Menu({ at, entries, onClose }: { at: { x: number; y: number }; entries: MenuEntry[]; onClose: () => void }) {
  const ref = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState(at);
  useLayoutEffect(() => {
    const el = ref.current!;
    setPos({ x: Math.max(8, Math.min(at.x, window.innerWidth - el.offsetWidth - 8)), y: Math.max(8, Math.min(at.y, window.innerHeight - el.offsetHeight - 8)) });
    el.querySelector<HTMLButtonElement>("button:not(:disabled)")?.focus();
  }, [at]);
  const close = useRef(onClose);
  close.current = onClose;
  useEffect(() => {
    const outside = (e: Event) => !ref.current?.contains(e.target as Node) && close.current();
    const gone = () => close.current();
    window.addEventListener("pointerdown", outside, true);
    window.addEventListener("wheel", outside, true);
    window.addEventListener("resize", gone);
    return () => {
      window.removeEventListener("pointerdown", outside, true);
      window.removeEventListener("wheel", outside, true);
      window.removeEventListener("resize", gone);
    };
  }, []);
  return (
    <div
      ref={ref}
      className="menu-pop b-menu"
      role="menu"
      aria-label="Selection actions"
      style={{ left: pos.x, top: pos.y }}
      onPointerDown={(e) => e.stopPropagation()}
      onDoubleClick={(e) => e.stopPropagation()}
      onContextMenu={(e) => {
        e.preventDefault();
        e.stopPropagation();
      }}
      onKeyDown={(e) => {
        const all = [...ref.current!.querySelectorAll<HTMLButtonElement>("button:not(:disabled)")];
        const now = all.indexOf(document.activeElement as HTMLButtonElement);
        const step = e.key === "ArrowDown" ? 1 : e.key === "ArrowUp" ? -1 : 0;
        e.stopPropagation(); // the board's own keys are not meant here
        if (step) all[(now + step + all.length) % all.length]?.focus();
        else if (e.key === "Escape" || e.key === "Tab") onClose();
        else return;
        e.preventDefault();
      }}
    >
      {entries.map((x) => (
        <Fragment key={x.label}>
        {x.gap && <hr />}
        <button
          role="menuitem"
          disabled={x.disabled}
          onClick={() => {
            onClose();
            x.run();
          }}
        >
          <span>{x.label}</span>
          {x.keys && <kbd>{x.keys}</kbd>}
        </button>
        </Fragment>
      ))}
    </div>
  );
}
