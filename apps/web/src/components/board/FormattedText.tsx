import { Fragment, type KeyboardEvent, memo } from "react";
import { markIndent, markRoom, type Para, safeHref } from "../../lib/boardFormat";
import { cx } from "../../lib/util";
import { inShareView, sayElsewhere } from "../../lib/shareView";

/** Opens in a new tab that knows nothing of this page: no referrer, no way back. */
export function openLink(url: string) {
  const href = safeHref(url);
  if (!href) return;
  const a = document.createElement("a");
  a.href = href;
  a.target = "_blank";
  a.rel = "noopener noreferrer";
  a.referrerPolicy = "no-referrer";
  a.click();
}

/** These keys are for the link or the box that has the focus; all others (undo, delete, arrows) stay the board's. */
const ownKeys = (e: KeyboardEvent) => ["Enter", " ", "Tab"].includes(e.key) && e.stopPropagation();

/** The lines of a formatted text. A click on a link is noticed by the board (it could be the start of a drag), a key opens it here. */
export const FormattedText = memo(function FormattedText({ paras, bold, reachable, onTick }: { paras: Para[]; bold: number; reachable: boolean; onTick?: (at: number) => void }) {
  const tab = reachable ? 0 : -1;
  return (
    <>
      {paras.map((p, n) => (
        <div key={n} className={cx("b-line", p.mark && "b-point", p.done && "b-done")} style={p.mark ? { paddingInlineStart: `${markRoom(p)}em` } : undefined}>
          {p.mark && (
            <span className="b-mark" style={{ insetInlineStart: `${markIndent(p)}em` }}>
              {p.mark === "bullet" ? (
                <i aria-hidden />
              ) : p.mark === "number" ? (
                <span className="b-number">{p.label}</span>
              ) : (
                <button
                  type="button"
                  role="checkbox"
                  className="b-check"
                  aria-checked={!!p.done}
                  aria-label={p.runs.map((r) => r.text).join("").trim() || "To do"}
                  tabIndex={tab}
                  disabled={!onTick}
                  onPointerDown={(e) => e.stopPropagation()}
                  onDoubleClick={(e) => e.stopPropagation()}
                  onKeyDown={ownKeys}
                  onClick={() => onTick?.(p.at!)}
                >
                  {p.done && (
                    <svg viewBox="0 0 10 10" aria-hidden>
                      <path d="M2,5.2 L4.2,7.4 L8.2,2.8" />
                    </svg>
                  )}
                </button>
              )}
            </span>
          )}
          {p.runs.map((r, k) => {
            const look = cx(r.italic && "b-f-italic", r.underline && r.strike ? "b-f-both" : r.underline ? "b-f-underline" : r.strike && "b-f-strike");
            const plain = look ? <span className={look}>{r.text}</span> : r.text;
            const words = r.bold ? <b style={{ fontWeight: bold }}>{plain}</b> : plain;
            if (!r.href) return <Fragment key={k}>{words}</Fragment>;
            // a share view opens nothing: a new tab would show this person's browser
            if (inShareView)
              return (
                <span key={k} className="b-f-underline" onClick={() => sayElsewhere("Links open")}>
                  {words}
                </span>
              );
            return (
              <a key={k} data-link href={r.href} title={r.href} target="_blank" rel="noopener noreferrer" referrerPolicy="no-referrer" draggable={false} tabIndex={tab} onKeyDown={ownKeys} onClick={(e) => e.detail > 0 && e.preventDefault()} onAuxClick={(e) => e.preventDefault()}>
                {words}
              </a>
            );
          })}
        </div>
      ))}
    </>
  );
});
