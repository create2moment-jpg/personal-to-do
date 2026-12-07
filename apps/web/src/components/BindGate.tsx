import { useCallback, useEffect, useState, type ReactNode } from "react";
import { apiFetch, bindSettled, forgetSigned, setBind, signStrayImages } from "../lib/bind";

interface Status {
  required: boolean;
  paired: boolean;
  bound: boolean;
  can_confirm: boolean;
}

type View = { kind: "loading" } | { kind: "app" } | { kind: "confirm"; error?: string } | { kind: "repair" };

/**
 * Pairing needs two things from a browser: its device cookie and the bind secret that pairing hands to the page
 * (lib/bind.ts). A browser paired by an older version has the cookie only: it is asked ONCE to "Confirm this
 * browser" (the server accepts that from this page's own origin and only for a device that has no secret yet).
 * After that, or if the confirmation is not possible any more, a new `ppos pair` link is the way in.
 */
export function BindGate({ children }: { children: ReactNode }) {
  const [view, setView] = useState<View>({ kind: "loading" });

  const check = useCallback(async () => {
    try {
      await bindSettled(); // a secret from the address is checked first
      const res = await apiFetch("/api/pair/status", { cache: "no-store" });
      if (!res.ok) return setView({ kind: "app" }); // the connection banner explains what is wrong
      const s = (await res.json()) as Status;
      if (!s.required || !s.paired || s.bound) {
        signStrayImages();
        return setView({ kind: "app" });
      }
      setView(s.can_confirm ? { kind: "confirm" } : { kind: "repair" });
    } catch {
      setView({ kind: "app" }); // the server is not reachable: the connection banner says so
    }
  }, []);

  useEffect(() => {
    void check();
  }, [check]);

  const confirm = async () => {
    try {
      const res = await apiFetch("/api/pair/bind", { method: "POST" });
      if (res.ok) {
        setBind(((await res.json()) as { secret: string }).secret);
        forgetSigned();
        return void check();
      }
      if (res.status === 409) return setView({ kind: "repair" });
      const d = (await res.json().catch(() => null)) as { detail?: string } | null;
      setView({ kind: "confirm", error: d?.detail ?? `The server answered ${res.status}.` });
    } catch {
      setView({ kind: "confirm", error: "Personal OS could not be reached. Try again." });
    }
  };

  if (view.kind === "app") return <>{children}</>;
  if (view.kind === "loading")
    return (
      <div className="fault-screen" role="status" aria-busy="true">
        <p className="faint">Opening Personal OS…</p>
      </div>
    );
  return (
    <div className="fault-screen" role="alert">
      <div className="fault-card">
        {view.kind === "confirm" ? (
          <>
            <h1>Confirm this browser</h1>
            <p>
              This browser was paired before Personal OS added a second, per-browser secret. Confirm it once, here, to keep using the app in this browser. Do this only if you opened Personal OS yourself, in this browser.
            </p>
            {view.error && <p>{view.error}</p>}
            <button className="btn primary" onClick={() => void confirm()}>
              Confirm this browser
            </button>
          </>
        ) : (
          <>
            <h1>Pair this browser again</h1>
            <p>This browser needs a new pairing link. On the computer that runs Personal OS, run `ppos pair` and open the link it prints in this browser.</p>
            <button className="btn primary" onClick={() => window.location.reload()}>
              Reload
            </button>
          </>
        )}
      </div>
    </div>
  );
}
