import { TimeField } from "../components/TimeField";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { AlertTriangle, CalendarCheck2, CheckCircle2, ClipboardCheck, Loader2, MinusCircle, Play, ShieldCheck, TrendingUp, XCircle } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import { api } from "../lib/api";
import { invalidateTasks } from "../lib/queries";
import type { WorkflowRun } from "../lib/types";
import { useUi } from "../lib/ui-store";
import { cx, relativeTime } from "../lib/util";
import "../styles/work-growth.css";
import "../styles/workflows.css";

const CARDS: { id: string; icon: typeof Play; title: string; lead: string; what: string; when: string }[] = [
  {
    id: "plan_week",
    icon: CalendarCheck2,
    title: "Plan my week",
    lead: "Fits your open work into the free time of each day.",
    what: "Takes overdue work, tasks due this week and unscheduled sprint work (on a weekend, next week's). The earliest day is filled first and nothing lands after its due date. It also suggests weekly objectives from your goals.",
    when: "Monday morning",
  },
  {
    id: "week_review",
    icon: ClipboardCheck,
    title: "Prepare my weekly review",
    lead: "Fills in your review and carries unfinished work over.",
    what: "Moves unfinished work to next Monday. Wins come from what you finished. Lessons, risks and focus are drafted by your local AI with citations, if it is on.",
    when: "Friday afternoon",
  },
  {
    id: "evidence_pack",
    icon: TrendingUp,
    title: "Build a promotion evidence pack",
    lead: "Gathers your evidence for one level into a note.",
    what: "For the level you pick, or the first one not fully covered: links the best-matching accepted evidence to each uncovered expectation, turns real gaps into tasks, and writes the pack as a note with quotes.",
    when: "Before a 1:1 or review",
  },
];

/** Agentic workflows: each proposes a checklist; nothing changes until you apply. */
export function WorkflowsView({ runId }: { runId?: string } = {}) {
  const qc = useQueryClient();
  const ui = useUi();
  const { data: runs = [], isSuccess: runsLoaded } = useQuery({ queryKey: ["workflow-runs"], queryFn: api.workflowRuns });
  const { data: schedules } = useQuery({ queryKey: ["workflow-schedules"], queryFn: api.workflowSchedules });
  const { data: career } = useQuery({ queryKey: ["career"], queryFn: api.career });
  const [level, setLevel] = useState("");
  const [busy, setBusy] = useState<string | null>(null);
  const [current, setCurrent] = useState<WorkflowRun | null>(null);
  const [keep, setKeep] = useState<Set<string>>(new Set());

  const open = (r: WorkflowRun) => {
    setCurrent(r);
    setKeep(new Set(r.actions.filter((a) => a.selected).map((a) => a.id)));
  };
  const proposal = useRef<HTMLElement>(null);
  // the tiles are tall: what was opened or just run must not stay below the fold
  useEffect(() => {
    proposal.current?.scrollIntoView({ block: "nearest" });
  }, [current?.id]);
  useEffect(() => {
    if (runId) void api.workflowRun(runId).then(open).catch(() => undefined); // from a "ready to review" message
  }, [runId]);
  const start = async (id: string) => {
    setBusy(id);
    try {
      open(await api.runWorkflow(id, id === "evidence_pack" && level ? { level } : {}));
      void qc.invalidateQueries({ queryKey: ["workflow-runs"] });
    } catch (e) {
      toast.error((e as Error).message);
    } finally {
      setBusy(null);
    }
  };
  const apply = async () => {
    if (!current) return;
    setBusy("apply");
    try {
      const r = await api.applyWorkflow(current.id, [...keep]);
      setCurrent(r);
      const ok = r.actions.filter((a) => a.outcome === "applied").length;
      const failed = r.actions.filter((a) => a.outcome?.startsWith("failed")).length;
      if (failed) toast.warning(`${ok} applied, ${failed} could not be applied — see the list`);
      else toast.success(`${ok} change(s) applied`);
      invalidateTasks(qc);
      for (const k of ["workflow-runs", "career", "notes", "week"]) void qc.invalidateQueries({ queryKey: [k] });
    } catch (e) {
      toast.error((e as Error).message);
    } finally {
      setBusy(null);
    }
  };

  return (
    <div className="page workflows-page">
      <header className="page-head">
        <div>
          <h1 className="page-title">Workflows</h1>
          <div className="page-sub">Multi-step helpers that read your records and propose a checklist. Nothing changes until you tick what to keep and apply it.</div>
        </div>
      </header>

      <div className="wf-cards">
        {CARDS.map((c) => {
          const last = runs.find((r) => r.workflow === c.id);
          return (
            <article key={c.id} className="wf-card" data-workflow={c.id} aria-label={c.title}>
              <div className="wf-when">
                <c.icon size={18} /> {c.when}
              </div>
              <h3>{c.title}</h3>
              <p className="wf-lead">{c.lead}</p>
              <details className="wf-more">
                <summary>What it does</summary>
                <p>{c.what}</p>
              </details>
              <div className="wf-card-foot">
                <button className="btn primary" disabled={busy !== null} onClick={() => void start(c.id)} aria-label={`Run ${c.title}`}>
                  {busy === c.id ? <Loader2 className="spin" /> : <Play />} Run
                </button>
                {last && (
                  <span className="wf-last">
                    Last run: {last.status}, {relativeTime(last.applied_at ?? last.created_at)}
                  </span>
                )}
              </div>
              <div className="wf-opts">
                {c.id === "evidence_pack" && (
                  <label className="wf-card-opts">
                    Level
                    <select className="select wg-select" value={level} onChange={(e) => setLevel(e.target.value)} aria-label="Level for the evidence pack">
                      <option value="">First level not fully covered (named in the result)</option>
                      {career?.levels.map((l) => (
                        <option key={l.level} value={l.level}>
                          {l.level}: {l.covered} of {l.total} covered
                        </option>
                      ))}
                    </select>
                  </label>
                )}
                {schedules?.[c.id] && <ScheduleControl workflow={c.id} value={schedules[c.id]!} onChange={() => void qc.invalidateQueries({ queryKey: ["workflow-schedules"] })} />}
              </div>
            </article>
          );
        })}
      </div>

      {current && (
        <section ref={proposal} className="card wf-run" aria-label={`Proposal: ${current.title}`}>
          <div className="wf-run-head">
            <div>
              <h3>{current.title}</h3>
              <div className="faint">{current.summary}</div>
            </div>
            <span className={cx("chip", current.status === "applied" ? "green" : current.status === "dismissed" ? "" : "accent")}>{current.status}</span>
          </div>
          {current.notes.map((n) => (
            <div key={n} className="wf-note">
              <AlertTriangle size={14} /> {n}
            </div>
          ))}
          {current.actions.length === 0 && <div className="faint" style={{ margin: "10px 0" }}>Nothing to propose right now.</div>}
          <ul className="wf-actions">
            {current.actions.map((a) => (
              <li key={a.id} className={cx(a.outcome && `out-${a.outcome.split(":")[0]}`)}>
                {current.status === "proposed" ? (
                  <input
                    type="checkbox"
                    className="check"
                    checked={keep.has(a.id)}
                    aria-label={a.label}
                    onChange={() => {
                      const next = new Set(keep);
                      if (next.has(a.id)) next.delete(a.id);
                      else next.add(a.id);
                      setKeep(next);
                    }}
                  />
                ) : a.outcome === "applied" ? (
                  <CheckCircle2 className="ok" size={16} aria-label="applied" />
                ) : a.outcome?.startsWith("failed") ? (
                  <XCircle className="bad" size={16} aria-label="failed" />
                ) : (
                  <MinusCircle className="faint" size={16} aria-label="skipped" />
                )}
                <div>
                  <div className="wf-label">{a.label}</div>
                  <div className="faint wf-detail">{a.outcome?.startsWith("failed") ? a.outcome : a.detail}</div>
                </div>
              </li>
            ))}
          </ul>
          {current.status === "proposed" ? (
            <div className="wf-foot">
              <span className="faint">
                <ShieldCheck size={13} /> Applied through the same rules as everywhere else, and recorded.
              </span>
              <button
                className="btn ghost"
                onClick={async () => {
                  setCurrent(await api.dismissWorkflow(current.id));
                  void qc.invalidateQueries({ queryKey: ["workflow-runs"] });
                }}
              >
                Dismiss
              </button>
              <button className="btn primary" disabled={keep.size === 0 || busy !== null} onClick={() => void apply()}>
                {busy === "apply" ? <Loader2 className="spin" /> : <CheckCircle2 />} Apply {keep.size}
              </button>
            </div>
          ) : (
            current.workflow === "evidence_pack" &&
            current.status === "applied" && (
              <div className="wf-foot">
                <button className="btn" onClick={() => ui.navigate("notes")}>
                  Open Notes
                </button>
                <button className="btn" onClick={() => ui.navigate("career")}>
                  Open Career
                </button>
              </div>
            )
          )}
        </section>
      )}

      {runs.length > 0 ? (
        <section className="wf-history" aria-label="Recent runs">
          <h2>Recent runs</h2>
          <div className="card wf-list">
            {runs.map((r) => (
              <button key={r.id} className={cx("wf-hist", current?.id === r.id && "on")} data-workflow={r.workflow} onClick={() => open(r)}>
                <span className="wf-hist-title">{r.title}</span>
                <span className="wf-hist-status">{r.status}</span>
                <span className="wf-hist-time">{relativeTime(r.applied_at ?? r.created_at)}</span>
              </button>
            ))}
          </div>
        </section>
      ) : (
        runsLoaded && !current && <p className="wf-none">Nothing run yet.</p>
      )}
    </div>
  );
}

const DAYS = ["Mondays", "Tuesdays", "Wednesdays", "Thursdays", "Fridays", "Saturdays", "Sundays"];

/** Prepare this workflow's proposal on a schedule (it still waits for your review). */
function ScheduleControl({ workflow, value: stored, onChange }: { workflow: string; value: { enabled: boolean; weekday: number; at_time: string }; onChange: () => void }) {
  // Shown immediately and saved in the background. This control is the only place a
  // schedule changes, so it keeps its own state (a refresh mid-edit must not undo a choice).
  const [value, setValue] = useState(stored);
  const save = async (next: { enabled: boolean; weekday: number; at_time: string }) => {
    setValue(next);
    try {
      await api.setWorkflowSchedule(workflow, next);
      onChange();
      if (next.enabled && !value.enabled) toast.success(`Will be prepared on ${DAYS[next.weekday]} at ${next.at_time}`, { description: "You still review and apply it — nothing changes on its own." });
    } catch (e) {
      toast.error((e as Error).message);
    }
  };
  return (
    <div className="wf-schedule">
      <label>
        <input type="checkbox" checked={value.enabled} onChange={(e) => void save({ ...value, enabled: e.target.checked })} aria-label={`Prepare ${workflow.replace("_", " ")} on a schedule`} /> Prepare on
      </label>
      <select className="select" value={value.weekday} disabled={!value.enabled} aria-label="Day" onChange={(e) => void save({ ...value, weekday: Number(e.target.value) })}>
        {DAYS.map((d, i) => (
          <option key={d} value={i}>
            {d}
          </option>
        ))}
      </select>
      <TimeField value={value.at_time} disabled={!value.enabled} onChange={(t) => void save({ ...value, at_time: t })} />
    </div>
  );
}

/** While the app is open: ask the server every few minutes whether a scheduled proposal is due. */
export function ScheduledWorkflowRunner() {
  const ui = useUi();
  const qc = useQueryClient();
  useEffect(() => {
    let stop = false;
    const tick = async () => {
      try {
        const runs = await api.runDueWorkflows();
        if (stop || !runs.length) return;
        void qc.invalidateQueries({ queryKey: ["workflow-runs"] });
        for (const r of runs) toast(`${r.title} is ready to review`, { description: r.summary, duration: 30_000, action: { label: "Review", onClick: () => ui.navigate("workflows", r.id) } });
      } catch {
        /* offline or locked: try again next time */
      }
    };
    void tick();
    const t = setInterval(() => void tick(), 5 * 60_000);
    return () => {
      stop = true;
      clearInterval(t);
    };
  }, [qc, ui]);
  return null;
}
