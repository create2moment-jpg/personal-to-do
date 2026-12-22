import { Plus, X } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import type { ScratchStore, Snapshot } from "../../lib/scratchStore";

/** The row of pad tabs: select, rename (double-click or F2), close, reorder (drag, or Alt+Shift+arrows). */
export function ScratchTabs({ snap, store, renaming, setRenaming, onClose }: { snap: Snapshot; store: ScratchStore; renaming: string | null; setRenaming: (id: string | null) => void; onClose: (id: string) => void }) {
  const [dragging, setDragging] = useState<string | null>(null);
  const [over, setOver] = useState<string | null>(null);
  const tabs = useRef<HTMLDivElement>(null);

  // keep the selected tab in view
  useEffect(() => {
    tabs.current?.querySelector<HTMLElement>('[aria-selected="true"]')?.scrollIntoView({ block: "nearest", inline: "nearest" });
  }, [snap.activeId, snap.pads.length]);

  const onKey = (e: React.KeyboardEvent, id: string, index: number) => {
    if (e.altKey && e.shiftKey && (e.key === "ArrowLeft" || e.key === "ArrowRight")) {
      e.preventDefault();
      store.move(id, index + (e.key === "ArrowLeft" ? -1 : 1));
      requestAnimationFrame(() => tabs.current?.querySelector<HTMLElement>(`[data-pad="${CSS.escape(id)}"] [role="tab"]`)?.focus());
    } else if (e.key === "ArrowLeft" || e.key === "ArrowRight") {
      e.preventDefault();
      const next = snap.pads[index + (e.key === "ArrowLeft" ? -1 : 1)];
      if (next) {
        store.select(next.id);
        requestAnimationFrame(() => tabs.current?.querySelector<HTMLElement>(`[data-pad="${CSS.escape(next.id)}"] [role="tab"]`)?.focus());
      }
    } else if (e.key === "F2") {
      e.preventDefault();
      setRenaming(snap.pads[index]!.key);
    }
  };

  return (
    <div className="scratch-tabs" role="tablist" aria-label="Pads" ref={tabs}>
      {snap.pads.map((p, i) => {
        const selected = p.id === snap.activeId;
        return (
          <div
            key={p.key}
            data-pad={p.id}
            className={`scratch-tab${selected ? " active" : ""}${over === p.id && dragging !== p.id ? " drop" : ""}`}
            draggable={renaming !== p.key}
            onDragStart={(e) => {
              setDragging(p.id);
              e.dataTransfer.effectAllowed = "move";
              e.dataTransfer.setData("text/plain", "");
            }}
            onDragOver={(e) => {
              if (dragging) {
                e.preventDefault();
                setOver(p.id);
              }
            }}
            onDrop={(e) => {
              e.preventDefault();
              if (dragging && dragging !== p.id) store.move(dragging, i);
              setDragging(null);
              setOver(null);
            }}
            onDragEnd={() => {
              setDragging(null);
              setOver(null);
            }}
          >
            {renaming === p.key ? (
              <RenameField title={p.title} placeholder={p.label} onType={(t) => store.setTitle(p.id, t)} onDone={() => setRenaming(null)} />
            ) : (
              <button type="button" role="tab" aria-selected={selected} tabIndex={selected ? 0 : -1} className="scratch-tab-label" title={`${p.label} (double-click to rename)`} onClick={() => store.select(p.id)} onDoubleClick={() => setRenaming(p.key)} onKeyDown={(e) => onKey(e, p.id, i)}>
                {p.label}
              </button>
            )}
            <button type="button" className="scratch-tab-close" aria-label={`Close ${p.label}`} title="Close (kept in the Archive)" onClick={() => onClose(p.id)}>
              <X />
            </button>
          </div>
        );
      })}
      <button type="button" className="btn ghost icon sm scratch-new" aria-label="New pad" title="New pad" onClick={() => store.newPad()}>
        <Plus />
      </button>
    </div>
  );
}

/** The name is stored while it is typed, like the text, so nothing is lost if the pad changes meanwhile. */
function RenameField({ title, placeholder, onType, onDone }: { title: string; placeholder: string; onType: (title: string) => void; onDone: () => void }) {
  const [v, setV] = useState(title);
  const initial = useRef(title);
  return (
    <input
      className="scratch-rename"
      aria-label="Pad name"
      autoFocus
      value={v}
      placeholder={placeholder}
      maxLength={200}
      onChange={(e) => {
        setV(e.target.value);
        onType(e.target.value);
      }}
      onFocus={(e) => e.currentTarget.select()}
      onBlur={onDone}
      onKeyDown={(e) => {
        e.stopPropagation();
        if (e.key === "Enter") onDone();
        else if (e.key === "Escape") {
          e.preventDefault();
          // only a name typed here is taken back, never one that came from another window
          if (v !== initial.current && title === v) onType(initial.current);
          onDone();
        }
      }}
    />
  );
}
