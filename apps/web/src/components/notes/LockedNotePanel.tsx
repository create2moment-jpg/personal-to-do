/** A locked note's place in the pane while the lock is closed. It never asks for the password by itself (B-172). */
import { useQueryClient } from "@tanstack/react-query";
import { Lock, LockOpen } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { lockFoundShut, requestUnlock } from "../../lib/lock";
import { allSavers, peekOutboxes } from "../../lib/noteSaver";
import { keys } from "../../lib/queries";
import { useKeyboardFrom } from "../../lib/takenAway";

export function LockedNotePanel({ noteId, title }: { noteId: string; title: string }) {
  const qc = useQueryClient();
  const panel = useRef<HTMLDivElement>(null);
  // typed here and not stored yet: the page holds it (read now and then: subscribing would look like an editor to the saver)
  const unstored = () => allSavers().some((s) => s.noteId === noteId && !s.idle);
  const [inPage, setInPage] = useState(unstored);
  useEffect(() => {
    setInPage(unstored());
    const t = window.setInterval(() => setInPage(unstored()), 500);
    return () => window.clearInterval(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [noteId]);
  useKeyboardFrom(panel);
  useEffect(() => lockFoundShut(), []);
  return (
    <div className="locked-panel" role="region" aria-label="Locked note" ref={panel} tabIndex={-1}>
      <Lock size={28} />
      <h2>{title}</h2>
      <p className="faint">This note is locked. Its text is encrypted on this computer.</p>
      {inPage ? (
        <p role="status">What you just typed is waiting in this page, not stored yet. Unlock to save it, and keep the page open until then.</p>
      ) : (
        peekOutboxes(noteId).length > 0 && <p role="status">Text you typed earlier is waiting. Unlock the note to get it back.</p>
      )}
      <button
        className="btn primary"
        onClick={async () => {
          if (await requestUnlock()) void qc.invalidateQueries({ queryKey: keys.note(noteId) });
        }}
      >
        <LockOpen /> Unlock
      </button>
    </div>
  );
}
