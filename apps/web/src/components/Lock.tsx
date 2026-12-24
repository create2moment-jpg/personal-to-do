import { useQueryClient } from "@tanstack/react-query";
import { Copy, KeyRound, Loader2, Lock, LockOpen, ShieldAlert } from "lucide-react";
import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { createPortal } from "react-dom";
import { toast } from "sonner";
import { api } from "../lib/api";
import { errorText } from "../lib/errors";
import { getCover, setCover, subscribeCover } from "../lib/lockCover";
import { lockWasClosed } from "../lib/lockOrder";
import { announceUnlocked, finishUnlock, forgetLockedContent, onUnlockAsked, picturesEncrypted, requestUnlock, useLockStatus, useLocksElsewhere } from "../lib/lock";
import { recoverLockedEntries } from "../lib/lockedCopy";
import { tellMarked } from "../lib/markedAway";
import { Dialog } from "./primitives";

/** One global dialog: unlock with the password (or recovery key), or set the password the first time. */
export function UnlockDialog() {
  const qc = useQueryClient();
  const [open, setOpen] = useState(false);
  const isOpen = useRef(false); // known at once, also to two requests that come in together
  const [reason, setReason] = useState("");
  const [configured, setConfigured] = useState(true);
  const [useRecovery, setUseRecovery] = useState(false);
  const [secret, setSecret] = useState("");
  const [repeat, setRepeat] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [recovery, setRecovery] = useState<string | null>(null);
  const encryptedBefore = useRef(0);

  // this dialog is always there; a marked-up picture not yet said is said at the start and when the lock opens, here or elsewhere
  useLocksElsewhere(() => void tellMarked());
  useEffect(
    () =>
      onUnlockAsked((why) => {
        void api
          .lockStatus()
          .then((s) => {
            if (s.unlocked) return finishUnlock(true);
            if (isOpen.current) return; // asked already: leave what is being typed alone, one answer serves every request
            isOpen.current = true;
            setConfigured(s.configured);
            encryptedBefore.current = s.pictures_encrypted ?? 0;
            setReason(why);
            setSecret("");
            setRepeat("");
            setError("");
            setUseRecovery(false);
            setRecovery(null);
            setOpen(true);
          })
          .catch(() => {
            if (!isOpen.current) finishUnlock(false); // else the open dialog still gives the answer
          });
      }),
    [],
  );

  const close = (ok: boolean) => {
    isOpen.current = false;
    setOpen(false);
    setSecret("");
    setRepeat("");
    finishUnlock(ok);
  };
  const unlocked = () => {
    for (const k of ["lock", "notes", "note", "boards"]) void qc.invalidateQueries({ queryKey: [k] }); // locked views reload themselves
    announceUnlocked();
    void tellMarked();
    void recoverLockedEntries((id) => void qc.invalidateQueries({ queryKey: ["note", id] })); // readable copies of locked notes left from before
  };
  const submit = async () => {
    setError("");
    if (!configured && secret !== repeat) return setError("The two passwords are different.");
    setBusy(true);
    try {
      if (!configured) {
        const r = await api.lockSetup(secret);
        setRecovery(r.recovery_key);
        unlocked();
      } else {
        await api.unlock(useRecovery ? { recovery_key: secret } : { password: secret });
        unlocked();
        void picturesEncrypted(encryptedBefore.current).then((n) => {
          if (n) toast(n === 1 ? "1 picture of your locked notes and boards is now encrypted too" : `${n} pictures of your locked notes and boards are now encrypted too`, { description: "A backup was made first." });
        });
        close(true);
      }
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog open={open} onClose={() => !recovery && close(false)} label={configured ? "Unlock" : "Set a lock password"} width={440}>
      <div className="lock-dialog" data-no-voice="">
        {recovery ? (
          <>
            <h3>
              <KeyRound size={18} /> Save your recovery key
            </h3>
            <p>
              If you forget the password, this key is the only way to open locked notes and boards. Nobody, including this app, can recover them without it. Write it down or keep it in a password
              manager.
            </p>
            <div className="recovery-key" aria-label="Recovery key">
              {recovery}
            </div>
            <div className="lock-actions">
              <button className="btn" onClick={() => void navigator.clipboard.writeText(recovery).then(() => toast.success("Recovery key copied"))}>
                <Copy /> Copy
              </button>
              <button className="btn primary" onClick={() => close(true)}>
                I have saved it
              </button>
            </div>
          </>
        ) : (
          <form
            onSubmit={(e) => {
              e.preventDefault();
              void submit();
            }}
          >
            <h3>
              {configured ? <Lock size={18} /> : <ShieldAlert size={18} />} {configured ? "Locked" : "Set a lock password"}
            </h3>
            <p className="faint">
              {configured
                ? reason && !/locked —/.test(reason)
                  ? reason
                  : "Enter your password to open locked notes and boards."
                : "One password protects every note and board you lock. Locked content is encrypted on this computer and is left out of search, the AI and exports. Backups made before you lock something still hold its text and pictures."}
            </p>
            <input
              className="input"
              type={useRecovery ? "text" : "password"}
              autoFocus
              autoComplete={configured ? "current-password" : "new-password"}
              aria-label={useRecovery ? "Recovery key" : configured ? "Password" : "New password"}
              placeholder={useRecovery ? "XXXXX-XXXXX-XXXXX-XXXXX-XXXXX" : configured ? "Password" : "At least 8 characters"}
              value={secret}
              onChange={(e) => setSecret(e.target.value)}
            />
            {!configured && (
              <input
                className="input"
                type="password"
                autoComplete="new-password"
                aria-label="Repeat password"
                placeholder="Repeat password"
                value={repeat}
                onChange={(e) => setRepeat(e.target.value)}
              />
            )}
            {error && (
              <div className="lock-error" role="alert">
                {error}
              </div>
            )}
            <div className="lock-actions">
              {configured && (
                <button type="button" className="btn ghost sm" onClick={() => (setUseRecovery(!useRecovery), setSecret(""), setError(""))}>
                  {useRecovery ? "Use password" : "Forgot password? Use recovery key"}
                </button>
              )}
              <span style={{ flex: 1 }} />
              <button type="button" className="btn ghost" onClick={() => close(false)}>
                Cancel
              </button>
              <button type="submit" className="btn primary" disabled={busy || !secret}>
                {busy ? <Loader2 className="spin" /> : configured ? <LockOpen /> : <Lock />} {configured ? "Unlock" : "Set password"}
              </button>
            </div>
          </form>
        )}
      </div>
    </Dialog>
  );
}

const mmss = (s: number) => `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;

/** Hides what is readable at once, whatever becomes of the request; says when the app could not be locked. */
export async function lockNow(qc: ReturnType<typeof useQueryClient>): Promise<void> {
  setCover({ failed: null });
  lockWasClosed();
  forgetLockedContent(qc);
  try {
    await api.lockNow();
  } catch (e) {
    setCover({ failed: e instanceof Error && e.name === "TimeoutError" ? "The app did not answer in time." : errorText(e) });
    return;
  }
  lifted(qc);
}

function lifted(qc: ReturnType<typeof useQueryClient>) {
  forgetLockedContent(qc); // what was read again while the lock was still open
  setCover(null);
  toast("Locked", {
    description: "Locked notes and boards need the password again.",
  });
}

/** Lies over the page while locking, and stays when it did not work. `where`: another window of this page, covered as well. */
export function LockCover({ where }: { where?: Window }) {
  const qc = useQueryClient();
  const cover = useSyncExternalStore(subscribeCover, getCover);
  const box = useRef<HTMLDivElement>(null);
  const win = where ?? window;
  const up = !!cover;
  // beneath the cover nothing takes the focus, a click or a key
  useEffect(() => {
    if (!up) return;
    const body = win.document.body;
    const made = new Set<Element>();
    const shut = () => {
      for (const el of body.children)
        if (el !== box.current && !el.hasAttribute("inert")) {
          el.setAttribute("inert", "");
          made.add(el);
        }
    };
    shut();
    const watch = new MutationObserver(shut);
    watch.observe(body, { childList: true });
    const stop = (e: Event) => e.stopImmediatePropagation(); // no shortcut works on what cannot be seen
    win.addEventListener("keydown", stop, true);
    return () => {
      watch.disconnect();
      win.removeEventListener("keydown", stop, true);
      for (const el of made) el.removeAttribute("inert");
    };
  }, [up, win]);
  // the app locks by itself after a while, or was locked elsewhere: then there is nothing left to say
  const failed = !!cover?.failed;
  useEffect(() => {
    if (!failed || where) return;
    const t = setInterval(() => void api.lockStatus().then((s) => !s.unlocked && getCover()?.failed && lifted(qc), () => undefined), 3000);
    return () => clearInterval(t);
  }, [failed, where, qc]);
  if (!cover) return null;
  const show = async () => {
    // closed meanwhile, or nobody can say: what is locked goes before the page is seen
    const unanswered = new Promise<false>((done) => setTimeout(done, 3000, false));
    const open = await Promise.race([api.lockStatus().then((s) => s.unlocked, () => false), unanswered]);
    if (!open) forgetLockedContent(qc);
    setTimeout(() => setCover(null)); // after the page has been drawn without it
  };
  return createPortal(
    <div ref={box} className="lock-cover" role="alertdialog" aria-modal="true" aria-label="Lock">
      {cover.failed === null ? (
        <p>Locking…</p>
      ) : (
        <div>
          <h2>Could not lock</h2>
          <p>{cover.failed}</p>
          <p>The page is hidden, but the app may still be unlocked, here and in other windows. It locks by itself after some minutes without use.</p>
          <div className="restored-actions">
            <button className="btn ghost" onClick={() => void show()}>
              Show the page
            </button>
            <button className="btn primary" autoFocus onClick={() => void lockNow(qc)}>
              Try again
            </button>
          </div>
        </div>
      )}
    </div>,
    win.document.body,
  );
}

/** Shown while unlocked: time until it locks again, and "Lock now". */
export function LockIndicator() {
  const qc = useQueryClient();
  const { data } = useLockStatus();
  const [left, setLeft] = useState(0);
  useEffect(() => setLeft(data?.seconds_left ?? 0), [data]);
  useEffect(() => {
    if (!data?.unlocked) return;
    const t = setInterval(() => setLeft((s) => Math.max(0, s - 1)), 1000);
    return () => clearInterval(t);
  }, [data?.unlocked]);
  if (!data?.unlocked) return null;
  return (
    <button className="lock-indicator" onClick={() => void lockNow(qc)} title="Locked notes and boards are open. Click to lock now. Using them keeps them open.">
      <LockOpen size={13} /> Unlocked {left > 0 ? `· ${mmss(left)}` : ""} · Lock now
    </button>
  );
}

/** Settings → Lock. */
export function LockSettings({ focus }: { focus?: boolean }) {
  const qc = useQueryClient();
  const { data: s, refetch } = useLockStatus();
  const [current, setCurrent] = useState("");
  const [next, setNext] = useState("");
  const [busy, setBusy] = useState(false);
  return (
    <section className="card settings-section" aria-label="Lock" ref={(el) => focus && el?.scrollIntoView({ block: "start" })}>
      <h3 style={{ display: "flex", gap: 8, alignItems: "center" }}>
        <Lock size={16} /> Lock
      </h3>
      <p>
        Lock private notes and boards with a password (in a note or board: <strong>Lock</strong>). Their content is encrypted on this computer and left out of search, the AI and exports. Titles stay
        visible. Pictures are encrypted too, unless something unlocked uses them. Backups made before you locked something still hold its text and pictures; they are kept until you delete them in Backup &amp; Data.
      </p>
      {!s ? null : !s.configured ? (
        <div className="setting-row">
          <div>
            <div className="s-label">Lock password</div>
            <div className="s-help">Not set yet. You also get a recovery key, the only way back if you forget the password.</div>
          </div>
          <button className="btn sm" onClick={() => void requestUnlock().then(() => refetch())}>
            <Lock /> Set password
          </button>
        </div>
      ) : (
        <>
          <div className="setting-row">
            <div>
              <div className="s-label">Status</div>
              <div className="s-help">{s.unlocked ? "Unlocked on this computer" : "Locked"}</div>
            </div>
            {s.unlocked ? (
              <button className="btn sm" onClick={() => void lockNow(qc)}>
                <Lock /> Lock now
              </button>
            ) : (
              <button className="btn sm" onClick={() => void requestUnlock()}>
                <LockOpen /> Unlock
              </button>
            )}
          </div>
          <label className="setting-row">
            <div>
              <div className="s-label">Lock again after</div>
              <div className="s-help">Minutes without using locked content. It also locks when the app stops.</div>
            </div>
            <select
              className="select"
              aria-label="Lock again after"
              value={s.idle_minutes}
              onChange={(e) =>
                void api
                  .setLockIdle(Number(e.target.value))
                  .then(() => refetch())
                  .catch((err: Error) => toast.error(err.message))
              }
            >
              {s.idle_choices.map((m) => (
                <option key={m} value={m}>
                  {m} min
                </option>
              ))}
            </select>
          </label>
          <form
            className="setting-row lock-change"
            onSubmit={async (e) => {
              e.preventDefault();
              setBusy(true);
              try {
                const recovery = current.replace(/[^A-Za-z0-9]/g, "").length === 25 && current.includes("-");
                await api.changeLockPassword({
                  new_password: next,
                  ...(recovery ? { recovery_key: current } : { current_password: current }),
                });
                toast.success("Lock password changed");
                setCurrent("");
                setNext("");
              } catch (err) {
                toast.error((err as Error).message);
              } finally {
                setBusy(false);
              }
            }}
          >
            <div>
              <div className="s-label">Change password</div>
              <div className="s-help">Enter the current password, or the recovery key if you forgot it.</div>
            </div>
            <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
              <input
                className="input"
                type="password"
                aria-label="Current password or recovery key"
                placeholder="Current password or recovery key"
                value={current}
                onChange={(e) => setCurrent(e.target.value)}
                autoComplete="current-password"
              />
              <input className="input" type="password" aria-label="New lock password" placeholder="New password" value={next} onChange={(e) => setNext(e.target.value)} autoComplete="new-password" />
              <button className="btn sm" disabled={busy || !current || next.length < 8}>
                Change
              </button>
            </div>
          </form>
        </>
      )}
    </section>
  );
}
