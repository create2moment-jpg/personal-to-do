import { Component, type ErrorInfo, type ReactNode } from "react";
import { hasUnsavedWork } from "../lib/unsaved";
import { apiFetch } from "../lib/bind";

/** Errors that mean "the app's files changed or the server is gone", not "a bug in this screen". */
export const isChunkError = (e: unknown) => /dynamically imported module|Unable to preload|Importing a module script failed|Loading chunk|Failed to fetch/i.test(String((e as Error)?.message ?? e));

const RELOADED = "ppos-chunk-reload";

/** After an upgrade an open tab asks for files that no longer exist: reload once, automatically — but never while
 *  something is unsaved (a board keeps its edits in this browser and sends them when the server is back), and never
 *  while the server is down (the reload would only land on the offline page). Returns true when it started a reload. */
export function reloadOnceForChunkError(e: unknown): boolean {
  if (!isChunkError(e) || hasUnsavedWork()) return false;
  try {
    const last = Number(sessionStorage.getItem(RELOADED) ?? 0);
    if (Date.now() - last < 30_000) return false; // already tried: show the message instead of looping
    sessionStorage.setItem(RELOADED, String(Date.now()));
  } catch {
    return false;
  }
  apiFetch("/api/health", { cache: "no-store" })
    .then((res) => {
      if (res.ok && !hasUnsavedWork()) window.location.reload();
    })
    .catch(() => undefined); // the server is down: the message below says so, and Reload stays available
  return true;
}

interface Props {
  children: ReactNode;
  /** A route-level boundary shows inline; the root one fills the window. */
  inline?: boolean;
  /** Say nothing of what failed (the share view: a message can hold the words of something private). */
  quiet?: boolean;
  /** Changing this resets the boundary (e.g. the current view). */
  resetKey?: string;
}

/** Catches render errors and failed lazy chunks so the app never goes blank: offers Try again and Reload. */
export class ErrorBoundary extends Component<Props, { error: Error | null }> {
  state: { error: Error | null } = { error: null };

  static getDerivedStateFromError(error: Error) {
    return { error };
  }

  componentDidCatch(error: Error, info: ErrorInfo) {
    console.error("Screen failed", error, info.componentStack);
    reloadOnceForChunkError(error);
  }

  componentDidUpdate(prev: Props) {
    if (this.state.error && prev.resetKey !== this.props.resetKey) this.setState({ error: null });
  }

  render() {
    const { error } = this.state;
    if (!error) return this.props.children;
    const chunk = isChunkError(error);
    const body = (
      <div className="fault-card" role="alert">
        <h1>{chunk ? "Couldn't load this screen" : "Something went wrong"}</h1>
        <p>
          {chunk
            ? "The app could not fetch part of itself. Personal OS may have been stopped or updated. Make sure it is running (`ppos serve`), then reload. Board edits that are not saved yet are kept in this browser and sent when Personal OS is back."
            : "This screen hit an unexpected problem. Your data is safe on this computer."}
        </p>
        <div style={{ display: "flex", gap: 8 }}>
          <button className="btn primary" onClick={() => window.location.reload()}>
            Reload
          </button>
          {!chunk && (
            <button className="btn ghost" onClick={() => this.setState({ error: null })}>
              Try again
            </button>
          )}
        </div>
        {!chunk && !this.props.quiet && <pre>{error.message}</pre>}
      </div>
    );
    return this.props.inline ? <div className="fault-inline">{body}</div> : <div className="fault-screen">{body}</div>;
  }
}
