import { useState } from "react";
import { type BoardItem, MAX_TEXT } from "../../lib/board";
import { cx } from "../../lib/util";

/** In-place text editing: Enter for a new line (single-line: Enter saves), Esc or click away saves. */
export function Editor({ item, onDone, onDraft, single }: { item: BoardItem; onDone: (text: string) => void; onDraft?: (text: string) => void; single?: boolean }) {
  const [v, setV] = useState(item.text);
  return (
    <>
    <textarea
      className={cx("b-editor", single && "single")}
      autoFocus
      value={v}
      aria-label="Edit text"
      onChange={(e) => {
        setV(e.target.value);
        onDraft?.(e.target.value);
      }}
      onPointerDown={(e) => e.stopPropagation()}
      onFocus={(e) => e.currentTarget.select()}
      onBlur={() => onDone(v)}
      onKeyDown={(e) => {
        e.stopPropagation();
        if (e.key === "Escape" || (e.key === "Enter" && (single || e.metaKey || e.ctrlKey))) {
          e.preventDefault();
          (e.target as HTMLTextAreaElement).blur();
        }
      }}
    />
    {v.length >= MAX_TEXT * 0.9 && (
      <span className={cx("b-counter", v.length >= MAX_TEXT && "full")} role="status">
        {v.length.toLocaleString()} / {MAX_TEXT.toLocaleString()}{v.length > MAX_TEXT ? " — will be shortened" : v.length === MAX_TEXT ? " — limit reached" : ""}
      </span>
    )}
    </>
  );
}
