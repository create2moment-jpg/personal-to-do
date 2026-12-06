import { useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";

type State = "ok" | "down" | "expired";

/** Watches the local server. While it is unreachable the app says so (instead of "Loading…" for ever)
 *  and comes back by itself when `ppos serve` is running again. */
export function ConnectionBanner() {
  const qc = useQueryClient();
  const [state, setState] = useState<State>("ok");
  const [first, setFirst] = useState(true); // nothing has loaded yet: show a full screen
  const was = useRef<State>("ok");
  useEffect(() => {
    let stop = false;
    const check = async () => {
      let next: State = "ok";
      try {
        const res = await fetch("/api/health", { cache: "no-store" });
        if (res.status === 401) next = "expired";
        else if (!res.ok && res.status >= 500) next = "down";
      } catch {
        next = "down";
      }
      if (stop) return;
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
  const text =
    state === "expired"
      ? "Your session with Personal OS ended. Reload, or open the pairing link that `ppos serve` prints."
      : "Personal OS is not reachable. Start it with `ppos serve`; this page reconnects by itself.";
  if (first)
    return (
      <div className="fault-screen" role="alert">
        <div className="fault-card">
          <h1>{state === "expired" ? "Signed out" : "Personal OS isn't running"}</h1>
          <p>{text}</p>
          <button className="btn primary" onClick={() => window.location.reload()}>
            Reload
          </button>
        </div>
      </div>
    );
  return (
    <div className="conn-banner" role="alert">
      {state === "expired" ? text : "Disconnected from Personal OS — your changes are kept and retried; reconnecting…"}
    </div>
  );
}
