import { useQueryClient } from "@tanstack/react-query";
import { Check, Circle, LoaderCircle, X } from "lucide-react";
import { useEffect, useState } from "react";
import { api } from "../lib/api";
import { useHealth, useUpdateStatus } from "../lib/queries";
import type { UpdateJob, UpdateStatus } from "../lib/types";
import { resumeUpdate, startUpdate, tookCheck, useUpdateRun } from "../lib/updateRun";
import { clockTime, getWorkspaceTimeZone } from "../lib/util";
import { Group, Row } from "./settings/controls";
import "../styles/update.css";

const day = (iso: string) => (iso ? new Date(iso).toLocaleDateString(undefined, { day: "numeric", month: "short", year: "numeric" }) : "");
/** In the same zone and form as the clock at the top right. */
const lookedAt = (seconds: number) => {
  const d = new Date(seconds * 1000);
  return `${d.toLocaleDateString(undefined, { timeZone: getWorkspaceTimeZone(), day: "numeric", month: "short" })} at ${clockTime(d)}`;
};

/** The version running, for the version line of "This app". `build`: the health answer's, a commit only in a git copy. */
export function useRunningVersion(build: string | undefined): string {
  const s = useUpdateStatus(0).data;
  const id = s?.running_build || (build && /^[0-9a-f]{10}$/.test(build) ? build : "");
  return id ? `version ${id.slice(0, 7)}${s?.running_date ? ` from ${day(s.running_date)}` : ""}` : "";
}

const STEP_ICON = { todo: Circle, now: LoaderCircle, done: Check, failed: X } as const;
const STEP_WORD = { todo: "waiting", now: "running", done: "done", failed: "failed" } as const;

function Progress({ job }: { job: UpdateJob }) {
  const failed = job.status === "failed";
  return (
    <div className="upd-progress" data-testid="update-progress">
      {job.status !== "done" && (
        <ol className="upd-steps" aria-label="Update steps">
          {job.steps.map((s) => {
            const state = s.state as keyof typeof STEP_ICON;
            const Icon = STEP_ICON[state] ?? Circle;
            return (
              <li key={s.key} data-state={state}>
                <Icon aria-hidden /> {s.label}
                <span className="sr-only"> ({STEP_WORD[state]})</span>
              </li>
            );
          })}
        </ol>
      )}
      {job.status === "running" && <p className="sx-help">The app is away for a moment while it restarts. This page reloads by itself.</p>}
      {job.status === "done" && <p className="upd-good">Updated.</p>}
      {failed && (
        <p className="upd-bad" role="alert">
          {job.message}
        </p>
      )}
      {failed && job.command && <div className="sx-code">{job.command}</div>}
      {job.output && (
        <details>
          <summary>Show the output</summary>
          <pre className="upd-output">{job.output}</pre>
        </details>
      )}
    </div>
  );
}

function News({ status }: { status: UpdateStatus }) {
  if (!status.new_count) return null;
  return (
    <div className="upd-news">
      <ul aria-label="What is new">
        {status.changes.map((c) => (
          <li key={c.id}>
            <span>{c.title}</span>
            <small>{day(c.date)}</small>
          </li>
        ))}
      </ul>
      {status.new_count > status.changes.length && <p className="sx-help">and {status.new_count - status.changes.length} smaller ones.</p>}
      {status.notes.length > 0 && (
        <details>
          <summary>The notes that come with it</summary>
          <pre className="upd-output">{status.notes.join("\n")}</pre>
        </details>
      )}
    </div>
  );
}

/** What to say about the version, in one line. */
function headline(s: UpdateStatus): string {
  if (s.problem) return s.problem;
  if (s.changed_files.length) return "These files in the app folder were changed, so it is not updated from here (nothing is thrown away):";
  if (s.new_count) return `A newer version is ready: ${s.new_count} change${s.new_count === 1 ? "" : "s"}.`;
  if (s.stale) return "The app folder holds a newer version than the one running. Finish the update to use it.";
  if (s.check_problem) return s.check_problem;
  if (s.checked_at) return "You have the newest version.";
  return "Nothing is looked up until you press Check for updates.";
}

export function UpdateSettings() {
  const qc = useQueryClient();
  const run = useUpdateRun();
  const status = useUpdateStatus(0);
  const [checking, setChecking] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const s = status.data;
  const { data: health } = useHealth();
  const runningBuild = useRunningVersion(health?.build).replace(/^version /, "build ");
  const running = run.job?.status === "running";

  const check = async () => {
    setChecking(true);
    setError(null);
    try {
      const looked = await api.updateCheck();
      await qc.cancelQueries({ queryKey: ["update-status"] }); // an older read must not undo it
      qc.setQueryData(["update-status"], looked);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not look for updates.");
    } finally {
      setChecking(false);
    }
  };

  useEffect(() => {
    void resumeUpdate();
  }, []);
  useEffect(() => {
    if (!run.checkAsked) return;
    tookCheck();
    void check();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [run.checkAsked]);
  // the folder changed while the update ran
  useEffect(() => {
    if (run.job?.status === "failed") void qc.invalidateQueries({ queryKey: ["update-status"] });
  }, [run.job?.status, qc]);

  const canUpdate = !!s && !s.problem && !s.changed_files.length && (s.new_count > 0 || s.stale) && !running;
  const problem = error ?? run.problem ?? (status.error instanceof Error ? status.error.message : null);

  return (
    <Group title="New versions" footer={`Checking asks only the place your copy came from${s?.source ? ` (${s.source})` : ""}, and only when you press the button. Updating runs the code from there with your rights: whoever can publish there decides what runs. Afterwards the app runs in the background: stop it with ppos stop.`}>
      <Row id="about-update" help="Get new versions from here." stack>
        <div className="upd">
          <p className="sx-help">You run {[`version ${health?.version ?? "…"}`, runningBuild].filter(Boolean).join(", ")}.</p>
          {s && (
            <p className={s.problem || s.changed_files.length || (s.check_problem && !s.new_count) ? "upd-bad" : "upd-head"} role="status">
              {headline(s)}
            </p>
          )}
          {s && s.changed_files.length > 0 && (
            <ul className="upd-files">
              {s.changed_files.map((f) => (
                <li key={f}>
                  <code>{f}</code>
                </li>
              ))}
            </ul>
          )}
          {s && s.new_count > 0 && s.stale && <p className="sx-help">The server also runs older code than the app folder holds.</p>}
          {s?.checked_at ? <p className="sx-help">Last looked {lookedAt(s.checked_at)}.</p> : null}
          {s && s.new_count > 0 && s.check_problem && <p className="upd-bad">{s.check_problem}</p>}
          {problem && (
            <p className="upd-bad" role="alert">
              {problem}
            </p>
          )}
          {canUpdate && s.new_source && (
            <p className="upd-bad">
              New versions now come from another address than last time: <code>{s.source}</code>. Update only if you know it.
            </p>
          )}
          <div className="upd-actions">
            <button type="button" className="sx-btn" disabled={checking || running} onClick={() => void check()}>
              {checking ? "Checking…" : "Check for updates"}
            </button>
            {canUpdate && (
              <button type="button" className="sx-btn upd-go" disabled={run.starting} onClick={() => void startUpdate(s.new_source ? s.source : undefined)}>
                {run.starting ? "Saving your text…" : s.new_source ? "Yes, update from there" : s.new_count ? "Update now" : "Finish the update"}
              </button>
            )}
          </div>
          {s && <News status={s} />}
          {run.job && run.job.status !== "idle" && <Progress job={run.job} />}
        </div>
      </Row>
    </Group>
  );
}
