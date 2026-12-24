import { toast } from "sonner";
import { ClipboardCheck, ClipboardX, KeyRound } from "lucide-react";
import { useEffect, useState } from "react";
import { useVault, vault } from "../../lib/vault";
import { cx } from "../../lib/util";

/** The time, every second while `on`. */
export function useSecond(on: boolean): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!on) return;
    setNow(Date.now());
    const t = window.setInterval(() => setNow(Date.now()), 500);
    return () => window.clearInterval(t);
  }, [on]);
  return now;
}
export const minutesLeft = (ms: number) => {
  const s = Math.max(0, Math.floor(ms / 1000));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
};

const NOTE = "ppos.vault.clipnote"; // only "was it shown", never a value
const noteSeen = () => {
  try {
    return localStorage.getItem(NOTE) === "1";
  } catch {
    return false;
  }
};

/** What is on the clipboard and for how long. Shown on every page: the countdown goes on after leaving the vault. */
export function VaultClip() {
  const { clip } = useVault();
  const now = useSecond(clip?.state === "counting");
  const [note, setNote] = useState(() => !noteSeen());
  if (!clip) return null;
  const left = Math.max(0, Math.ceil((clip.until - now) / 1000));
  const what = clip.label || "Password";
  const gotIt = () => {
    setNote(false);
    try {
      localStorage.setItem(NOTE, "1");
    } catch {
      /* told again next time */
    }
  };
  return (
    <div className={cx("vt-clip", clip.state === "pending" && "warn")} role="status" aria-label="Clipboard">
      <div className="vt-clip-row">
        {clip.state === "pending" ? <ClipboardX aria-hidden /> : <ClipboardCheck aria-hidden />}
        {clip.state === "counting" ? (
          <span className="vt-clip-text">
            {what} copied. <span aria-hidden>Cleared in {left} s</span>
            <small className="muted" style={{ display: "block" }}>
              Then the clipboard is emptied, also of anything you copy meanwhile.
            </small>
          </span>
        ) : clip.state === "cleared" ? (
          <span className="vt-clip-text">The clipboard was cleared. If you copied something else in another program meanwhile, copy it again.</span>
        ) : (
          <span className="vt-clip-text">The password may still be on the clipboard. It is cleared when you click here.</span>
        )}
        {clip.state !== "cleared" && (
          <>
            <button type="button" className="btn sm" onClick={() => void vault.clearClipboard(true)}>
              Clear now
            </button>
            <button type="button" className="btn sm ghost" onClick={() => vault.keepClipboard()}>
              Do not clear
            </button>
          </>
        )}
      </div>
      {clip.state === "counting" && <span className="vt-clip-bar" style={{ transform: `scaleX(${left / 30})` }} aria-hidden />}
      {note && clip.state !== "cleared" && (
        <div className="vt-clip-note">
          <span>A clipboard manager (Klipper, CopyQ, a GNOME extension) keeps its own history, and this page cannot clear that. Turn its history off for passwords, if it can.</span>
          <button type="button" className="btn sm ghost" onClick={gotIt}>
            Got it
          </button>
        </div>
      )}
    </div>
  );
}

/** In the sidebar on every page while the vault is open here. */
export function VaultIndicator() {
  const { open, deadline } = useVault();
  const now = useSecond(open);
  if (!open) return null;
  return (
    <button className="lock-indicator" onClick={() => void vault.lock().catch((e: Error) => toast.error(`This window is locked, but the app could not be told: ${e.message}`))} title="The vault is open in this window. Click to lock it now.">
      <KeyRound size={13} /> <span>Vault open · {minutesLeft(deadline - now)} · Lock now</span>
    </button>
  );
}
