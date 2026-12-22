import { useState } from "react";
import { type BoardItem, MAX_TEXT } from "../../lib/board";
import { cx } from "../../lib/util";

export interface EditorProps {
  item: BoardItem;
  onDone: (text: string) => void;
  onDraft?: (text: string) => void;
}
type Rich = typeof import("./TextEditor").TextEditor;
let rich: Rich | null = null;
/** Fetch the text box that shows formatting, once a board is open. Until it is here (or if it cannot be fetched) a plain one is used,
 *  so that no key press is ever lost. */
export const loadTextEditor = () => void import("./TextEditor").then((m) => (rich = m.TextEditor)).catch(() => undefined);

export function Counter({ length, max }: { length: number; max: number }) {
  if (length < max * 0.9) return null;
  return (
    <span className={cx("b-counter", length >= max && "full")} role="status">
      {length.toLocaleString()} / {max.toLocaleString()}{length > max ? " — will be shortened" : length === max ? " — limit reached" : ""}
    </span>
  );
}

/** In-place text editing: Enter for a new line (single-line: Enter saves), Esc or click away saves. */
export function Editor({ single, ...props }: EditorProps & { single?: boolean }) {
  const [Box] = useState<Rich | null>(() => (single ? null : rich)); // stays the same one while it is open
  return Box ? <Box {...props} /> : <PlainEditor {...props} single={single} />;
}

function PlainEditor({ item, onDone, onDraft, single }: EditorProps & { single?: boolean }) {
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
    <Counter length={v.length} max={MAX_TEXT} />
    </>
  );
}
