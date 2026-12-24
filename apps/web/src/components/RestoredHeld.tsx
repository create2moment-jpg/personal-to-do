/** After a restore: unsaved text of locked notes and boards, held by this page. Shown only after the password of the data as it is now was checked. */
import { useEffect, useState } from "react";
import { toast } from "sonner";
import { api } from "../lib/api";
import { errorText } from "../lib/errors";
import { onLockSignal } from "../lib/lockSignal";
import { type Held, heldAfterRestore } from "../lib/restoreHeld";
import { Dialog } from "./primitives";

export function RestoredHeld() {
  const [held, setHeld] = useState<Held[]>(heldAfterRestore);
  const [open, setOpen] = useState(false);
  const [configured, setConfigured] = useState<boolean | null>(null);
  const [checked, setChecked] = useState(false); // the password was right, and the lock has not closed since
  const [secret, setSecret] = useState("");
  const [recovery, setRecovery] = useState(false);
  const [error, setError] = useState("");
  const [kept, setKept] = useState<string[]>([]);
  useEffect(() => {
    const look = () => {
      const now = heldAfterRestore();
      setHeld(now);
      // "once you unlock it is saved" is not true any more
      for (const h of now) for (const id of [`waiting-${h.key.slice(5)}`, `keep:rescue:${h.key.slice(5)}`]) toast.dismiss(id);
    };
    look();
    const t = window.setInterval(look, 1000);
    return () => window.clearInterval(t);
  }, []);
  const hide = () => setChecked(false); // a password being typed stays: the lock state can arrive late
  useEffect(() => onLockSignal((s) => void (s.type === "lock-closed" && hide())), []);
  useEffect(() => {
    if (!checked) return;
    // it can close by itself, or elsewhere (asking does not count as using it)
    const t = window.setInterval(() => void api.lockStatus().then((s) => !s.unlocked && hide(), hide), 3000);
    return () => window.clearInterval(t);
  }, [checked]);
  if (!held.length && !kept.length) return null;
  const close = () => (setOpen(false), hide(), setSecret(""), setError(""));
  const show = () => {
    setOpen(true);
    setConfigured(null);
    void api.lockStatus().then((s) => setConfigured(s.configured), (e) => setError(errorText(e)));
  };
  const check = async () => {
    setError("");
    try {
      await api.unlock(recovery ? { recovery_key: secret } : { password: secret });
      setSecret("");
      setChecked(true);
    } catch (e) {
      setError(`${errorText(e)} It is the password of the data as it is now that counts: the restored backup can have an older or newer one than yours.`);
    }
  };
  const keep = async (h: Held) => {
    setError("");
    try {
      const title = await h.keep();
      setKept((k) => [...k, title]);
      setHeld(heldAfterRestore());
    } catch (e) {
      setError(errorText(e));
    }
  };
  return (
    <>
      {held.length > 0 && (
        <p>
          <strong>This page still holds text you typed into a locked note or board that was not saved.</strong> Reloading loses it.{" "}
          <button className="btn sm" onClick={show}>
            Read it
          </button>
        </p>
      )}
      <Dialog open={open} onClose={close} label="Unsaved locked text" width={560}>
        <div className="lock-dialog restored-held">
          <h3>Unsaved locked text</h3>
          {configured === false ? (
            <p>The restored data has no lock password, so the text cannot be shown safely. It is still held here: keep this page open, put back the data from before in another window (Settings → Backup & Data), then read it here.</p>
          ) : !checked ? (
            <form
              onSubmit={(e) => {
                e.preventDefault();
                void check();
              }}
            >
              <p className="faint">Enter the password of the data as it is now. Nothing is shown without it.</p>
              <input className="input" type="password" autoFocus autoComplete="off" aria-label={recovery ? "Recovery key" : "Password"} value={secret} onChange={(e) => setSecret(e.target.value)} />
              <div className="restored-actions">
                <button type="button" className="btn ghost" onClick={() => setRecovery(!recovery)}>
                  {recovery ? "Use the password" : "Use the recovery key"}
                </button>
                <button type="submit" className="btn primary" disabled={!secret}>
                  Show
                </button>
              </div>
            </form>
          ) : (
            <>
              {held.map((h) => (
                <section key={h.key} aria-label={h.title}>
                  <h4>{h.title}</h4>
                  <textarea className="input" readOnly rows={6} aria-label={`Unsaved text of ${h.title}`} value={h.text} />
                  <div className="restored-actions">
                    <button className="btn ghost" onClick={() => void navigator.clipboard.writeText(h.text).then(() => toast.success("Copied"), () => setError("Select the text and copy it."))}>
                      Copy
                    </button>
                    <button className="btn" onClick={() => void keep(h)}>
                      Save as a new locked {h.kind}
                    </button>
                  </div>
                </section>
              ))}
              {kept.map((title) => (
                <p key={title} role="status">
                  Saved as “{title}”, locked. Reload to see it.
                </p>
              ))}
            </>
          )}
          {error && <p role="alert">{error}</p>}
        </div>
      </Dialog>
    </>
  );
}
