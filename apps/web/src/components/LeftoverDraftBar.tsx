import { useEffect, useState } from "react";
import { toast } from "sonner";
import { discardLeftoverDraft, leftoverDraft, resumeLeftoverDraft, useEditing } from "../lib/layoutStore";

/** A calm notice: an edit of the layout was left unfinished (its tab was closed). Never starts by itself. */
export function LeftoverDraftBar() {
  const editing = useEditing();
  const [name, setName] = useState<string | null>(null);
  useEffect(() => {
    const look = () => setName(leftoverDraft()?.name ?? null);
    look();
    const t = window.setInterval(look, 5000);
    window.addEventListener("storage", look);
    return () => (window.clearInterval(t), window.removeEventListener("storage", look));
  }, [editing]);
  if (!name || editing) return null;
  return (
    <div className="lay-leftover" role="region" aria-label="Unsaved layout changes">
      <span>
        You have unsaved layout changes{name ? <> to <strong>{name}</strong></> : null}.
      </span>
      <button
        type="button"
        className="btn sm primary"
        onClick={() => {
          if (resumeLeftoverDraft()) window.location.hash = "#/today";
          else toast("Those changes are no longer there.");
          setName(null);
        }}
      >
        Resume
      </button>
      <button type="button" className="btn sm" onClick={() => (discardLeftoverDraft(), setName(null))}>
        Discard
      </button>
    </div>
  );
}
