import { useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { isOutdated, seeBuild, subscribeOutdated } from "../lib/appVersion";
import { UpdatedBar } from "./UpdatedBar";
import { markRestored } from "../lib/restoreGuard";
import { apiFetch } from "../lib/bind";
import "../styles/work-growth.css";

type State = "ok" | "down" | "expired" | "unpaired" | "restored";

/** Remembered per browser: has this browser ever been paired with this version? (Tells "never paired" from "pairing ended".
 *  A new key: the browser of an upgrade has used the app before, but never through pairing.) */
const PAIRED = "ppos-paired-v2";
const wasPaired = () => {
  try {
    return localStorage.getItem(PAIRED) === "1";
  } catch {
    return true;
  }
};

const LATER = "ppos-copy-reminder-later";
const remindLater = () => {
  try {
    return Number(localStorage.getItem(LATER)) || 0;
  } catch {
    return 0;
  }
};

/** Watches the local server. While it is unreachable the app says so (instead of "Loading…" for ever)
 *  and comes back by itself when `ppos serve` is running again. */
export function ConnectionBanner() {
  const qc = useQueryClient();
  const [state, setState] = useState<State>("ok");
  const outdated = useSyncExternalStore(subscribeOutdated, isOutdated); // the app was updated since this page loaded
  const [first, setFirst] = useState(true); // nothing has loaded yet: show a full screen
  const was = useRef<State>("ok");
  const [notice, setNotice] = useState<string | null>(null); // an interrupted restore was resolved at start
  const [backupProblem, setBackupProblem] = useState<string | null>(null); // the automatic backup is failing
  const [copyReminder, setCopyReminder] = useState<string | null>(null); // the copy in a second place is overdue
  const [later, setLater] = useState(remindLater);
  const epoch = useRef<number | null>(null); // the restore generation this tab loaded with
  useEffect(() => {
    let stop = false;
    const check = async () => {
      let next: State = "ok";
      try {
        const res = await apiFetch("/api/health", { cache: "no-store" });
        if (res.status === 401) next = wasPaired() ? "expired" : "unpaired";
        else if (!res.ok && res.status >= 500) next = "down";
        else {
          try {
            localStorage.setItem(PAIRED, "1");
          } catch {
            /* optional */
          }
          if (res.ok) {
            const h = (await res.json().catch(() => null)) as { restore_epoch?: number; restoring?: boolean; restore_notice?: string | null; backup_problem?: string | null; copy_reminder?: string | null; build?: string } | null;
            if (h) {
              seeBuild(h.build);
              setNotice(h.restore_notice ?? null);
              setBackupProblem(h.backup_problem ?? null);
              setCopyReminder(h.copy_reminder ?? null);
            }
            if (h && typeof h.restore_epoch === "number" && !h.restoring) {
              if (epoch.current === null) epoch.current = h.restore_epoch;
              else if (h.restore_epoch !== epoch.current) {
                markRestored();
                next = "restored";
              }
            }
          }
        }
      } catch {
        next = "down";
      }
      if (stop) return;
      if (was.current === "restored" && next === "ok") next = "restored"; // stays until reloaded
      if (next === "ok" && was.current !== "ok") void qc.invalidateQueries(); // back: refresh what is on screen
      was.current = next;
      setState(next);
      if (next === "ok") setFirst(false);
    };
    void check();
    const t = setInterval(() => void check(), 5000);
    const on = () => void check();
    window.addEventListener("online", on);
    window.addEventListener("offline", on);
    document.addEventListener("visibilitychange", on);
    return () => {
      stop = true;
      clearInterval(t);
      window.removeEventListener("online", on);
      window.removeEventListener("offline", on);
      document.removeEventListener("visibilitychange", on);
    };
  }, [qc]);
  if (state === "ok" && outdated) return <UpdatedBar />;
  if (state === "ok" && backupProblem && !notice)
    return (
      <div className="conn-banner" role="alert" data-testid="backup-problem">
        {backupProblem} Open Settings → Backup & restore.
      </div>
    );
  if (state === "ok" && notice)
    return (
      <div className="conn-banner" role="status" data-testid="restore-notice">
        {notice}{" "}
        <button
          className="btn sm"
          onClick={() => {
            setNotice(null);
            void apiFetch("/api/backup/notice", { method: "DELETE" }).catch(() => undefined);
          }}
        >
          Dismiss
        </button>
      </div>
    );
  if (state === "ok" && copyReminder && Date.now() > later)
    return (
      <div className="conn-banner calm" role="status" data-testid="copy-reminder">
        {copyReminder}{" "}
        <a className="btn sm" href="#/settings/backup-copy">
          Open settings
        </a>{" "}
        <button
          className="btn sm"
          onClick={() => {
            const until = Date.now() + 20 * 3_600_000;
            setLater(until);
            try {
              localStorage.setItem(LATER, String(until));
            } catch {
              /* then only this page remembers it */
            }
          }}
        >
          Remind me tomorrow
        </button>
      </div>
    );
  if (state === "ok") return null;
  if (state === "restored")
    return (
      <div className="conn-banner" role="alert">
        Data was restored (in another tab or window) — reload to see it. Saving is paused here so older content can’t overwrite it.{" "}
        <button className="btn sm" onClick={() => window.location.reload()}>
          Reload
        </button>
      </div>
    );
  const text =
    state === "unpaired"
      ? "This browser isn't paired yet (each browser is paired once). On the computer that runs Personal OS, run `ppos pair` and open the link it prints in this browser."
      : state === "expired"
        ? "This browser was paired before, but the pairing no longer works (it was signed out or reset). Run `ppos pair` on the computer that runs Personal OS and open the new link in this browser."
        : "Personal OS is not reachable. Start it with `ppos serve`; this page reconnects by itself.";
  const auth = state === "expired" || state === "unpaired";
  if (first)
    return (
      <div className="fault-screen" role="alert">
        <div className="fault-card">
          <h1>{state === "unpaired" ? "Pair this browser" : state === "expired" ? "Pair this browser again" : "Personal OS isn't running"}</h1>
          <p>{text}</p>
          <button className="btn primary" onClick={() => window.location.reload()}>
            Reload
          </button>
        </div>
      </div>
    );
  return (
    <div className="conn-banner" role="alert">
      {auth ? text : "Disconnected from Personal OS — your changes are kept and retried; reconnecting…"}
    </div>
  );
}
