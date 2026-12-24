/** After a restore: unsaved text of locked notes and boards, held by this page. Shown only after the password of the data as it is now was checked. */
import { useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import { api } from "../lib/api";
import { errorText } from "../lib/errors";
import { onLockSignal } from "../lib/lockSignal";
import { type Held, heldAfterRestore } from "../lib/restoreHeld";
import { lockNow } from "./Lock";
import { Dialog } from "./primitives";

export function RestoredHeld() {
  const qc = useQueryClient();
  const opened = useRef(false); // this dialog opened the lock: closing it closes the lock again
  const closings = useRef(0);
  const [held, setHeld] = useState<Held[]>(heldAfterRestore);
  const [open, setOpen] = useState(false);
  const [configured, setConfigured] = useState<boolean | null>(null);
  const [checked, setChecked] = useState(false); // the password was right, and the lock has not closed since
  const [secret, setSecret] = useState("");
  const [recovery, setRecovery] = useState(false);
  const [error, setError] = useState("");
  const [kept, setKept] = useState<{ title: string; notKept: string }[]>([]);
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
  const close = () => {
    closings.current++;
    setOpen(false);
    hide();
    setSecret("");
    setError("");
    if (opened.current) void lockNow(qc);
    opened.current = false;
  };
  const show = () => {
    setOpen(true);
    setConfigured(null);
    void api.lockStatus().then((s) => setConfigured(s.configured), (e) => setError(errorText(e)));
  };
  const check = async () => {
    setError("");
    try {
      const asked = closings.current;
      const before = await api.lockStatus().catch(() => null);
      await api.unlock(recovery ? { recovery_key: secret } : { password: secret });
      // closed while it was being checked: nothing is shown, and what this opened is closed again
      if (closings.current !== asked) return void (!before?.unlocked && lockNow(qc));
      if (!before?.unlocked) opened.current = true;
      setSecret("");
      setChecked(true);
    } catch (e) {
      setError(`${errorText(e)} It is the password of the data as it is now that counts: the restored backup can have an older or newer one than yours.`);
    }
  };
  const keep = async (h: Held) => {
    setError("");
    try {
      const done = await h.keep();
      if (done) setKept((k) => [...k, done]);
      setHeld(heldAfterRestore());
    } catch (e) {
      setError(errorText(e));
    }
  };
  return (
    <>
      {held.length > 0 && (
        <p>
          <strong>This page still holds unsaved changes to a locked note or board.</strong> Reloading loses them.{" "}
          <button className="btn sm" onClick={show}>
            Read it
          </button>
        </p>
      )}
      <Dialog open={open} onClose={close} label="Unsaved locked changes" width={560}>
        <div className="lock-dialog restored-held">
          <h3>Unsaved locked changes</h3>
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
                  {h.text && <textarea className="input" readOnly rows={6} aria-label={`Unsaved text of ${h.title}`} value={h.text} />}
                  {h.also && <p className="faint">{h.also}</p>}
                  <div className="restored-actions">
                    {h.text && (
                      <button className="btn ghost" onClick={() => void navigator.clipboard.writeText(h.text).then(() => toast.success("Copied"), () => setError("Select the text and copy it."))}>
                        Copy
                      </button>
                    )}
                    <button className="btn" onClick={() => void keep(h)}>
                      {h.saves ? `Save as a new locked ${h.kind}` : "Forget these removals"}
                    </button>
                  </div>
                </section>
              ))}
              {kept.map((k, n) => (
                <p key={n} role="status">
                  Saved as “{k.title}”, locked. Reload to see it. {k.notKept}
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
