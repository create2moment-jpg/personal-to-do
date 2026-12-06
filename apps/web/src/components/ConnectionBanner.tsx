import { useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";
import { markRestored } from "../lib/restoreGuard";

type State = "ok" | "down" | "expired" | "unpaired" | "restored";

/** Remembered per browser: has this browser ever been signed in? (Tells "never paired" from "session ended".) */
const PAIRED = "ppos-paired-once";
const wasPaired = () => {
  try {
    return localStorage.getItem(PAIRED) === "1";
  } catch {
    return true;
  }
};

/** Watches the local server. While it is unreachable the app says so (instead of "Loading…" for ever)
 *  and comes back by itself when `ppos serve` is running again. */
export function ConnectionBanner() {
  const qc = useQueryClient();
  const [state, setState] = useState<State>("ok");
  const [first, setFirst] = useState(true); // nothing has loaded yet: show a full screen
  const was = useRef<State>("ok");
  const epoch = useRef<number | null>(null); // the restore generation this tab loaded with
  useEffect(() => {
    let stop = false;
    const check = async () => {
      let next: State = "ok";
      try {
        const res = await fetch("/api/health", { cache: "no-store" });
        if (res.status === 401) next = wasPaired() ? "expired" : "unpaired";
        else if (!res.ok && res.status >= 500) next = "down";
        else {
          try {
            localStorage.setItem(PAIRED, "1");
          } catch {
            /* optional */
          }
          if (res.ok) {
            const h = (await res.json().catch(() => null)) as { restore_epoch?: number; restoring?: boolean } | null;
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
      ? "This browser isn't paired yet. On the computer that runs Personal OS, run `ppos pair` and open the link it prints in this browser."
      : state === "expired"
        ? "This browser's pairing is no longer valid (it may have been reset). Run `ppos pair` on the computer that runs Personal OS and open the new link."
        : "Personal OS is not reachable. Start it with `ppos serve`; this page reconnects by itself.";
  const auth = state === "expired" || state === "unpaired";
  if (first)
    return (
      <div className="fault-screen" role="alert">
        <div className="fault-card">
          <h1>{state === "unpaired" ? "Pair this browser" : state === "expired" ? "Signed out" : "Personal OS isn't running"}</h1>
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
