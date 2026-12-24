import { useQueryClient } from "@tanstack/react-query";
import { type ReactNode, useEffect, useRef, useState, useSyncExternalStore } from "react";
import { isOutdated, seeBuild, subscribeOutdated } from "../lib/appVersion";
import { UpdatedBar } from "./UpdatedBar";
import { isRestored, markRestored, subscribeRestored } from "../lib/restoreGuard";
import { onLockSignal } from "../lib/lockSignal";
import { RestoredHeld } from "./RestoredHeld";
import { apiFetch } from "../lib/bind";
import { type DiskFull, setDiskFull, useDiskFull } from "../lib/diskFull";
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

const COPY_LATER = "ppos-copy-reminder-later";
const DISK_LATER = "ppos-disk-low-later";

/** "Remind me tomorrow": is it that time yet, and the button. */
function useLater(key: string): [boolean, ReactNode] {
  const [until, setUntil] = useState(() => {
    try {
      return Number(localStorage.getItem(key)) || 0;
    } catch {
      return 0;
    }
  });
  const button = (
    <button
      className="btn sm"
      onClick={() => {
        const next = Date.now() + 20 * 3_600_000;
        setUntil(next);
        try {
          localStorage.setItem(key, String(next));
        } catch {
          /* then only this page remembers it */
        }
      }}
    >
      Remind me tomorrow
    </button>
  );
  return [Date.now() > until, button];
}

function WhatHelps({ text }: { text: string }) {
  if (!text) return null;
  return (
    <details className="conn-help">
      <summary>What helps</summary>
      {text}
    </details>
  );
}

/** Watches the local server. While it is unreachable the app says so (instead of "Loading…" for ever)
 *  and comes back by itself when `ppos serve` is running again. */
export function ConnectionBanner({ quiet = false }: { /** Only what stops the work (no notices about backups): the share view. */ quiet?: boolean }) {
  const qc = useQueryClient();
  const [reached, setState] = useState<State>("ok");
  const restored = useSyncExternalStore(subscribeRestored, isRestored);
  const state = restored && reached === "ok" ? "restored" : reached; // any answer can tell, not only the one asked for here
  const outdated = useSyncExternalStore(subscribeOutdated, isOutdated); // the app was updated since this page loaded
  const [first, setFirst] = useState(true); // nothing has loaded yet: show a full screen
  const was = useRef<State>("ok");
  const [notice, setNotice] = useState<string | null>(null); // an interrupted restore was resolved at start
  const [backupProblem, setBackupProblem] = useState<string | null>(null); // the automatic backup is failing
  const [copyReminder, setCopyReminder] = useState<string | null>(null); // the copy in a second place is overdue
  const [copyDue, copyLater] = useLater(COPY_LATER);
  const [diskDue, diskLater] = useLater(DISK_LATER);
  const diskFull = useDiskFull();
  const wasFull = useRef(false);
  const [unreadable, setUnreadable] = useState(false); // so full that nothing can be shown either
  const [diskLow, setDiskLow] = useState<DiskFull | null>(null);
  const epoch = useRef<number | null>(null); // the restore generation this tab loaded with
  useEffect(() => {
    let stop = false;
    const check = async () => {
      let next: State = "ok";
      let unreadableNow = false;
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
            const h = (await res.json().catch(() => null)) as { restore_epoch?: number; restoring?: boolean; restore_notice?: string | null; backup_problem?: string | null; copy_reminder?: string | null; schema_version?: number; disk_full?: string | null; disk_low?: string | null; disk_help?: string | null; build?: string } | null;
            if (h) {
              seeBuild(h.build);
              setNotice(h.restore_notice ?? null);
              setBackupProblem(h.backup_problem ?? null);
              setCopyReminder(h.copy_reminder ?? null);
              const help = h.disk_help ?? "";
              setDiskLow(h.disk_low ? { message: h.disk_low, help } : null);
              setDiskFull(h.disk_full ? { message: h.disk_full, help } : null);
              unreadableNow = !!h.disk_full && h.schema_version === 0;
              setUnreadable(unreadableNow);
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
      if (isRestored() && next === "ok") next = "restored"; // stays until reloaded
      if (next === "ok" && was.current !== "ok") void qc.invalidateQueries(); // back: refresh what is on screen
      was.current = next;
      setState(next);
      if (next === "ok" && !unreadableNow) setFirst(false);
    };
    void check();
    const t = setInterval(() => void check(), 5000);
    const on = () => void check();
    const offLock = onLockSignal((s) => void (s.type === "lock-closed" && on())); // a restore closes the lock: look at once
    window.addEventListener("online", on);
    window.addEventListener("offline", on);
    document.addEventListener("visibilitychange", on);
    return () => {
      stop = true;
      clearInterval(t);
      offLock();
      window.removeEventListener("online", on);
      window.removeEventListener("offline", on);
      document.removeEventListener("visibilitychange", on);
    };
  }, [qc]);
  useEffect(() => {
    if (wasFull.current && !diskFull) {
      void qc.invalidateQueries();
      window.dispatchEvent(new Event("online")); // what waits to be sent goes at once
    }
    wasFull.current = !!diskFull;
  }, [diskFull, qc]);
  if (state === "ok" && quiet)
    return diskFull ? ( // without the folder and the sizes: other people are looking
      <div className="conn-banner" role="alert" data-testid="disk-full">
        The disk is full. What you change is kept here and saved as soon as there is space.
      </div>
    ) : outdated ? (
      <UpdatedBar quiet />
    ) : null;
  if (state === "ok" && diskFull && first && unreadable)
    return (
      <div className="fault-screen" role="alert" data-testid="disk-full">
        <div className="fault-card">
          <h1>The disk is full</h1>
          <p>{diskFull.message} This page goes on by itself as soon as there is space.</p>
          <p>{diskFull.help}</p>
        </div>
      </div>
    );
  if (state === "ok" && diskFull)
    return (
      <div className="conn-banner" role="alert" data-testid="disk-full">
        {diskFull.message} Saving goes on by itself as soon as there is space; what you type is kept until then. <WhatHelps text={diskFull.help} />
      </div>
    );
  if (state === "ok" && outdated) return <UpdatedBar />; // after a full disk: there is no reloading into one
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
  if (state === "ok" && diskLow && diskDue)
    return (
      <div className="conn-banner calm" role="status" data-testid="disk-low">
        {diskLow.message} <WhatHelps text={diskLow.help} /> {diskLater}
      </div>
    );
  if (state === "ok" && copyReminder && copyDue)
    return (
      <div className="conn-banner calm" role="status" data-testid="copy-reminder">
        {copyReminder}{" "}
        <a className="btn sm" href="#/settings/backup-copy">
          Open settings
        </a>{" "}
        {copyLater}
      </div>
    );
  if (state === "ok") return null;
  if (state === "restored")
    return (
      <div className="conn-banner" role="alert">
        Data was restored — reload to see it. Saving is paused here so older content can’t overwrite it.{" "}
        <button className="btn sm" onClick={() => window.location.reload()}>
          Reload
        </button>
        <RestoredHeld />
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
