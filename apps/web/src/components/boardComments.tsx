import { Check, MessageSquare, RotateCcw, Trash2, X } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { type BoardItem, type CardRef, PIN, isResolved, itemText, totalVotes, votesOf, voteResults } from "../lib/board";
import { cx } from "../lib/util";
import "../styles/board-comments.css";

// ---------------------------------------------------------------- comments (B-045)

/** The little bubble on a board item. Clicking opens its popover; it is never dragged or selected. */
export function CommentPin({ comment, at, open, onOpen }: { comment: BoardItem; at: { x: number; y: number }; open: boolean; onOpen: () => void }) {
  return (
    <button
      type="button"
      data-pin={comment.id}
      className={cx("b-comment-pin", isResolved(comment) && "resolved", open && "open")}
      style={{ left: at.x, top: at.y, width: PIN, height: PIN }}
      aria-label="Comment"
      aria-expanded={open}
      title={comment.text || "Empty comment"}
      onPointerDown={(e) => e.stopPropagation()}
      onDoubleClick={(e) => e.stopPropagation()}
      onClick={onOpen}
    >
      <MessageSquare size={13} />
    </button>
  );
}

/** Edit one comment: the text is saved when the popover closes (Escape, click away) or on Resolve / Reopen. */
export function CommentPopover({
  comment,
  target,
  left,
  top,
  boxRef,
  onSave,
  onDraft,
  onClose,
  onResolve,
  onDelete,
}: {
  comment: BoardItem;
  target: string;
  left: number;
  top: number;
  /** The box itself, for a caller that moves it while the board is zoomed. */
  boxRef?: React.RefObject<HTMLDivElement>;
  onSave: (text: string) => void;
  onDraft?: (text: string) => void;
  onClose: (text: string) => void;
  onResolve: (text: string, resolved: boolean) => void;
  onDelete: () => void;
}) {
  const [text, setText] = useState(comment.text);
  const latest = useRef(text);
  latest.current = text;
  const own = useRef<HTMLDivElement>(null);
  const root = boxRef ?? own;
  const resolved = isResolved(comment);
  const close = useRef(onClose);
  close.current = onClose;
  useEffect(() => {
    const away = (e: PointerEvent) => {
      const el = e.target as HTMLElement | null;
      if (root.current?.contains(el) || el?.closest("[data-pin]")) return;
      close.current(latest.current);
    };
    const esc = (e: KeyboardEvent) => e.key === "Escape" && close.current(latest.current);
    window.addEventListener("pointerdown", away, true);
    window.addEventListener("keydown", esc);
    return () => {
      window.removeEventListener("pointerdown", away, true);
      window.removeEventListener("keydown", esc);
    };
  }, []);
  return (
    <div
      ref={root}
      className="b-comment-pop"
      role="dialog"
      aria-label="Comment"
      style={{ left, top }}
      onPointerDown={(e) => e.stopPropagation()}
      onDoubleClick={(e) => e.stopPropagation()}
      onWheel={(e) => e.stopPropagation()}
    >
      {target && <div className="b-comment-target">On: {target}</div>}
      <textarea
        autoFocus
        className="b-comment-text"
        aria-label="Comment text"
        placeholder="Write a note to yourself…"
        value={text}
        rows={3}
        onChange={(e) => {
          setText(e.target.value);
          onDraft?.(e.target.value);
        }}
        onBlur={() => onSave(text)}
      />
      <div className="b-comment-actions">
        <button type="button" className="btn sm ghost" onClick={() => onResolve(text, !resolved)}>
          {resolved ? <RotateCcw /> : <Check />} {resolved ? "Reopen" : "Resolve"}
        </button>
        <button type="button" className="btn sm ghost danger" onClick={onDelete}>
          <Trash2 /> Delete
        </button>
      </div>
    </div>
  );
}

/** Right-hand list of comments: click one to go to it. */
export function CommentsPanel({
  comments,
  items,
  refs,
  showResolved,
  onShowResolved,
  onPick,
  onClose,
}: {
  comments: BoardItem[];
  items: BoardItem[];
  refs: Record<string, CardRef>;
  showResolved: boolean;
  onShowResolved: (v: boolean) => void;
  onPick: (c: BoardItem) => void;
  onClose: () => void;
}) {
  const shown = comments.filter((c) => showResolved || !isResolved(c));
  return (
    <aside className="b-comments-panel" role="complementary" aria-label="Comments" onPointerDown={(e) => e.stopPropagation()} onDoubleClick={(e) => e.stopPropagation()} onWheel={(e) => e.stopPropagation()}>
      <div className="b-panel-head">
        <strong>Comments</strong>
        <button className="btn icon sm ghost" aria-label="Close comments" onClick={onClose}>
          <X />
        </button>
      </div>
      <label className="b-panel-check">
        <input type="checkbox" checked={showResolved} onChange={(e) => onShowResolved(e.target.checked)} /> Show resolved
      </label>
      {shown.length === 0 ? (
        <div className="faint b-panel-empty">{comments.length ? "No open comments." : "No comments yet. Select an item and choose “Add comment”."}</div>
      ) : (
        <ul>
          {shown.map((c) => {
            const t = c.to_id ? items.find((i) => i.id === c.to_id) : undefined;
            const excerpt = t ? itemText(t, refs).trim().split("\n")[0]!.slice(0, 50) || t.kind : "";
            return (
              <li key={c.id}>
                <button className={cx("b-panel-entry", isResolved(c) && "resolved")} onClick={() => onPick(c)}>
                  <span className="b-panel-text">{c.text || "(empty comment)"}</span>
                  {excerpt && <span className="b-panel-on">On: {excerpt}</span>}
                  {isResolved(c) && <span className="b-panel-on">Resolved</span>}
                </button>
              </li>
            );
          })}
        </ul>
      )}
    </aside>
  );
}

// ---------------------------------------------------------------- dot-voting (B-045)

/** The dot on a voted item (top-left corner). */
export function VoteBadge({ item }: { item: BoardItem }) {
  const n = votesOf(item);
  if (!n) return null;
  return (
    <span className="b-votes" aria-label={`${n} ${n === 1 ? "vote" : "votes"}`}>
      {n}
    </span>
  );
}

export function VoteBanner({
  items,
  refs,
  onDone,
  onClear,
  onGo,
  resultsOpen,
  setResultsOpen,
}: {
  items: BoardItem[];
  refs: Record<string, CardRef>;
  onDone: () => void;
  onClear: () => void;
  onGo: (i: BoardItem) => void;
  resultsOpen: boolean;
  setResultsOpen: (v: boolean) => void;
}) {
  const total = totalVotes(items);
  const results = voteResults(items, refs);
  return (
    <div className="b-vote" onPointerDown={(e) => e.stopPropagation()} onDoubleClick={(e) => e.stopPropagation()}>
      <div className="b-vote-bar" role="status" aria-label="Voting">
        <span>
          Voting — click an item to add a dot, Alt+click to remove · {total} {total === 1 ? "dot" : "dots"}
        </span>
        <button className="btn sm ghost" aria-expanded={resultsOpen} onClick={() => setResultsOpen(!resultsOpen)}>
          Results
        </button>
        <button className="btn sm ghost danger" disabled={!total} onClick={onClear}>
          Clear votes
        </button>
        <button className="btn sm" onClick={onDone}>
          Done
        </button>
      </div>
      {resultsOpen && (
        <div className="b-vote-results" role="dialog" aria-label="Vote results">
          {results.length === 0 ? (
            <div className="faint">No dots yet.</div>
          ) : (
            <ol>
              {results.map((r) => (
                <li key={r.item.id}>
                  <button onClick={() => onGo(r.item)}>
                    <span className="b-res-n">{r.votes}</span>
                    <span className="b-res-label">{r.label}</span>
                  </button>
                </li>
              ))}
            </ol>
          )}
        </div>
      )}
    </div>
  );
}
