import { useQuery, useQueryClient } from "@tanstack/react-query";
import { ChevronLeft, CalendarRange, Check, ClipboardCopy, FileText, Loader2, Lock, RefreshCw, Info, Sparkles, Trash2, Unlock, XCircle, Printer } from "lucide-react";
import { printPage } from "../lib/printPage";
import { useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import { RankBars } from "../components/charts";
import { ConfirmDialog } from "../components/ConfirmDialog";
import { DialogueDoc } from "../components/dialogues/DialogueDoc";
import { DialogueList } from "../components/dialogues/DialogueList";
import "../styles/dialogues.css";
import { EmptyState, Kpi } from "../components/primitives";
import { api } from "../lib/api";
import { draftReadyToast } from "../lib/draftToast";
import { readableBullet } from "../lib/citations";
import type { DueReview, Review, ReviewDraft, ReviewKind, ReviewSection } from "../lib/types";
import type { FieldSaver } from "../lib/fieldSaver";
import { useFieldSaver } from "../lib/useFieldSaver";
import { useUi } from "../lib/ui-store";
import { cx, formatMinutes, relativeTime } from "../lib/util";
import "../styles/work-growth.css";
import "../styles/reviews.css";
import { leftOutLocked } from "../lib/leftOut";

const KIND_LABEL: Record<ReviewKind, string> = { month: "Monthly", bimonth: "Bi-monthly", quarter: "Quarterly", year: "Annual" };
const SECTIONS: { key: ReviewSection; label: string; placeholder: string }[] = [
  { key: "highlights", label: "Highlights", placeholder: "What went well? What are you proud of?" },
  { key: "challenges", label: "Challenges", placeholder: "What was hard, slow or blocked?" },
  { key: "learnings", label: "Learnings", placeholder: "What did you learn about the work, or about how you work?" },
  { key: "next_focus", label: "Next focus", placeholder: "What will you focus on next period?" },
];

export function ReviewsView({ reviewId }: { reviewId?: string }) {
  const ui = useUi();
  const qc = useQueryClient();
  const { data: due = [], isSuccess: dueLoaded } = useQuery({ queryKey: ["reviews", "due"], queryFn: api.dueReviews });
  const { data: all = [] } = useQuery({ queryKey: ["reviews", "all"], queryFn: api.reviews });
  // "Dialogues" is the second tab: `dialogues`, or one of them as `d-<id>`
  const dialogues = reviewId === "dialogues" || !!reviewId?.startsWith("d-");
  const dialogue = dialogues && reviewId!.startsWith("d-") ? reviewId!.slice(2) : undefined;
  const selected = dialogues ? undefined : reviewId;
  const earlier = all.filter((r) => !due.some((d) => d.review_id === r.id));

  const open = async (d: DueReview) => {
    if (d.review_id) return ui.navigate("reviews", d.review_id);
    const r = await api.openReview(d.kind, d.period);
    void qc.invalidateQueries({ queryKey: ["reviews"] });
    ui.navigate("reviews", r.id);
  };

  return (
    <div className="knowledge-layout reviews-layout" data-landing={(!dialogues && !selected) || undefined} data-pane={dialogues ? (dialogue ? "detail" : "list") : undefined}>
      <aside className="notes-sidebar">
        <div className="notes-sidebar-head">
          <h1 className="page-title" style={{ fontSize: "1.43rem" }}>
            Reviews
          </h1>
          <div className="segmented dlg-tabs" role="group" aria-label="Show">
            <button type="button" aria-pressed={!dialogues} onClick={() => ui.navigate("reviews")}>
              Reviews
            </button>
            <button type="button" aria-pressed={dialogues} onClick={() => ui.navigate("reviews", "dialogues")}>
              Dialogues
            </button>
          </div>
        </div>
        <div className="notes-items">
          {dialogues && <DialogueList selected={dialogue} />}
          {!dialogues && (
            <>
          <div className="section-label review-group">Due & in progress</div>
          {due.map((d) => (
            <button key={`${d.kind}-${d.period}`} className={cx("note-item", d.review_id === selected && "active")} onClick={() => void open(d)}>
              <span className="n-title">{d.label}</span>
              <span className="n-meta">
                {KIND_LABEL[d.kind]} ·{" "}
                <span className={cx("chip", STATUS_CHIP[statusOf(d)])} style={{ height: "1.15rem" }}>
                  {STATUS_LABEL[statusOf(d)]}
                </span>
              </span>
            </button>
          ))}
          {earlier.length > 0 && <div className="section-label review-group">Earlier</div>}
          {earlier.map((r) => (
            <button key={r.id} className={cx("note-item", r.id === selected && "active")} onClick={() => ui.navigate("reviews", r.id)}>
              <span className="n-title">{r.label}</span>
              <span className="n-meta">
                {KIND_LABEL[r.kind]} · {r.status === "final" ? "Final" : "Draft"}
              </span>
            </button>
          ))}
            </>
          )}
        </div>
      </aside>
      <div className="editor-wrap">
        {dialogues && (
          <button className="notes-back btn sm ghost" aria-label="Back to the list of dialogues" onClick={() => ui.navigate("reviews", "dialogues")}>
            <ChevronLeft /> Dialogues
          </button>
        )}
        {dialogue ? (
          <DialogueDoc key={dialogue} id={dialogue} />
        ) : dialogues ? (
          <div className="page" style={{ maxWidth: "52rem" }}>
            <EmptyState icon={CalendarRange} title="Prepare a review or development dialogue">
              Give it a date and the time it looks back on. What is recorded from those days is listed for you, you choose the few things to bring, and the result is one ordinary note.
            </EmptyState>
          </div>
        ) : selected ? (
          <ReviewDoc key={selected} id={selected} />
        ) : (
          dueLoaded && <ReviewsLanding due={due} earlier={earlier} open={(d) => void open(d)} openEarlier={(id) => ui.navigate("reviews", id)} />
        )}
      </div>
    </div>
  );
}

type Status = "due" | "progress" | "draft" | "final";
const STATUS_LABEL: Record<Status, string> = { due: "Due", progress: "In progress", draft: "Draft", final: "Final" };
const STATUS_CHIP: Record<Status, string> = { due: "orange", progress: "", draft: "accent", final: "green" };
const statusOf = (d: DueReview): Status => (d.status === "final" ? "final" : d.status === "draft" ? "draft" : d.in_progress ? "progress" : "due");

function ReviewTile({ label, kind, status, onClick }: { label: string; kind: ReviewKind; status: Status; onClick: () => void }) {
  return (
    <button type="button" className="review-tile" data-status={status} onClick={onClick}>
      <strong>{label}</strong>
      <span>{KIND_LABEL[kind]}</span>
      <em>
        {status === "final" && <Lock size={14} />}
        {STATUS_LABEL[status]}
      </em>
    </button>
  );
}

/** Nothing opened yet: the periods as tiles, coloured by how far they are. */
function ReviewsLanding({ due, earlier, open, openEarlier }: { due: DueReview[]; earlier: Review[]; open: (d: DueReview) => void; openEarlier: (id: string) => void }) {
  const ordered = [...due].sort((a, b) => Number(a.in_progress) - Number(b.in_progress)); // finished periods first
  const waiting = due.filter((d) => !d.in_progress && d.status !== "final").length;
  return (
    <div className="page reviews-landing">
      <h2 className="reviews-headline">{waiting ? `${waiting} review${waiting === 1 ? "" : "s"} waiting for you` : "Nothing is waiting"}</h2>
      <p className="reviews-caption">Numbers come from your own records. You write the words, or check a draft from your local AI.</p>
      <div className="review-tiles">
        {ordered.map((d) => (
          <ReviewTile key={`${d.kind}-${d.period}`} label={d.label} kind={d.kind} status={statusOf(d)} onClick={() => open(d)} />
        ))}
      </div>
      {earlier.length > 0 && (
        <>
          <h3 className="reviews-earlier">Earlier</h3>
          <div className="review-tiles small">
            {earlier.map((r) => (
              <ReviewTile key={r.id} label={r.label} kind={r.kind} status={r.status === "final" ? "final" : "draft"} onClick={() => openEarlier(r.id)} />
            ))}
          </div>
        </>
      )}
    </div>
  );
}

function ReviewDoc({ id }: { id: string }) {
  const ui = useUi();
  const qc = useQueryClient();
  const { data: r, isError, isLoading } = useQuery({ queryKey: ["reviews", "one", id], queryFn: () => api.review(id), retry: false });
  const [confirmDelete, setConfirmDelete] = useState(false);
  const { data: ai } = useQuery({ queryKey: ["ai-status"], queryFn: api.aiStatus, staleTime: 60_000 });
  const [draft, setDraft] = useState<ReviewDraft | null>(null);
  const [drafting, setDrafting] = useState(false);
  const savers = useRef(new Map<string, { label: string; saver: FieldSaver }>()); // every section's field saver
  const [finalizing, setFinalizing] = useState(false);
  if (isError && !r)
    return (
      <div className="page wg-notfound">
        <h2 style={{ margin: 0 }}>This review no longer exists</h2>
        <span>It may have been deleted, or the link is out of date.</span>
        <button className="btn" onClick={() => ui.navigate("reviews")}>
          Back to Reviews
        </button>
      </div>
    );
  if (!r || isLoading) return <div className="page faint">Loading…</div>;
  const s = r.snapshot;
  const final = r.status === "final";
  const items = Object.fromEntries(s.items.map((i) => [i.id, i.text]));
  const reload = (next: Review) => {
    qc.setQueryData(["reviews", "one", id], next);
    void qc.invalidateQueries({ queryKey: ["reviews", "due"] });
    void qc.invalidateQueries({ queryKey: ["reviews", "all"] });
  };
  // Finalizing freezes the review (the server refuses later edits), so every section's pending text is saved first,
  // and the review is not finalized while one of them cannot be saved.
  const finalize = async () => {
    if (finalizing) return;
    setFinalizing(true);
    try {
      const entries = [...savers.current.values()];
      await Promise.all(entries.map((e) => e.saver.flush()));
      const stuck = entries.filter((e) => e.saver.dirty || e.saver.failing);
      if (stuck.length) {
        toast.error("The review was not finalized", {
          description: `${stuck.map((e) => e.label).join(", ")} could not be saved yet. What you typed is kept; try again when it shows as saved.`,
        });
        return;
      }
      reload(await api.finalizeReview(id, true));
    } catch (e) {
      toast.error((e as Error).message);
    } finally {
      setFinalizing(false);
    }
  };
  const goalsAchieved = s.goals.filter((g) => g.achieved_in_period).length;
  const skillsUp = s.skills.filter((k) => k.from !== null && k.to > k.from).length;

  return (
    <div className="page review-doc">
      <header className="page-head">
        <div>
          <div className="section-label">
            {KIND_LABEL[r.kind]} review · {s.start} → {s.end}
            {!s.complete && " · period still running"}
          </div>
          <h1 className="page-title">{r.label}</h1>
          <div className="page-sub">
            {final ? (
              <>
                <Lock size={13} /> Final since {relativeTime(r.finalized_at!)} — numbers frozen
              </>
            ) : (
              <>Numbers as of {relativeTime(s.computed_at)}</>
            )}
            {r.ai_model && <span className="faint"> · AI draft used ({r.ai_model})</span>}
          </div>
        </div>
        <div className="review-actions">
          {!final && (
            <button className="btn sm ghost" onClick={async () => reload(await api.refreshReview(id))} title="Recompute from your records">
              <RefreshCw /> Refresh numbers
            </button>
          )}
          {!final && (
            <button
              className="btn sm"
              disabled={drafting || !ai?.enabled}
              title={ai?.enabled ? "Draft bullets from your records with your local model" : "Turn on Local AI in Settings to draft"}
              onClick={async () => {
                setDrafting(true);
                try {
                  const d = await api.draftReview(id);
                  setDraft(d);
                  draftReadyToast(d);
                } catch (e) {
                  toast.error((e as Error).message);
                } finally {
                  setDrafting(false);
                }
              }}
            >
              {drafting ? <Loader2 className="spin" /> : <Sparkles />} Draft with AI
            </button>
          )}
          <button
            className="btn sm ghost"
            onClick={async () => {
              await navigator.clipboard.writeText(await api.reviewMarkdown(id));
              toast.success("Copied as Markdown");
            }}
          >
            <ClipboardCopy /> Copy
          </button>
          <button
            className="btn sm ghost"
            title="Print this review, or save it as PDF"
            onClick={async () => {
              try {
                await Promise.all([...savers.current.values()].map((e) => e.saver.flush()));
                const now = await api.review(id);
                printPage(now.label, `${KIND_LABEL[now.kind]} review · ${s.start} to ${s.end} · ${s.tasks.completed} tasks completed`, [
                  { heading: "Highlights", text: now.highlights },
                  { heading: "Challenges", text: now.challenges },
                  { heading: "Learnings", text: now.learnings },
                  { heading: "Next focus", text: now.next_focus },
                ]);
              } catch (e) {
                toast.error((e as Error).message);
              }
            }}
          >
            <Printer /> Print
          </button>
          <button
            className={cx("btn sm", !final && "primary")}
            disabled={finalizing}
            onClick={async () => {
              if (!final) return finalize();
              try {
                reload(await api.finalizeReview(id, false));
              } catch (e) {
                toast.error((e as Error).message);
              }
            }}
          >
            {final ? <Unlock /> : <Check />} {final ? "Reopen" : "Finalize"}
          </button>
          <button
            className="btn icon sm ghost danger"
            aria-label="Delete review"
            onClick={() => setConfirmDelete(true)}
          >
            <Trash2 />
          </button>
          <ConfirmDialog
            open={confirmDelete}
            title={`Delete the ${r.label} review?`}
            confirmLabel="Delete"
            danger
            onClose={() => setConfirmDelete(false)}
            onConfirm={async () => {
              await api.deleteReview(id);
              setConfirmDelete(false);
              void qc.invalidateQueries({ queryKey: ["reviews"] });
              ui.navigate("reviews");
            }}
          >
            Your numbers are recomputed from your records if you open this period again; the text you wrote here is lost.
          </ConfirmDialog>
        </div>
      </header>

      <div className="kpis">
        <Kpi label="Tasks completed" value={String(s.tasks.completed)} sub={`${formatMinutes(s.tasks.actual_minutes)} logged · ${formatMinutes(s.tasks.estimated_minutes)} estimated`} />
        <Kpi label="Estimate accuracy" value={s.tasks.accuracy === null ? "—" : `${Math.round(s.tasks.accuracy * 100)}%`} sub={s.tasks.both_count ? `${formatMinutes(s.tasks.both_actual_minutes ?? 0)} logged ÷ ${formatMinutes(s.tasks.both_estimated_minutes ?? 0)} estimated, on ${s.tasks.both_count} task${s.tasks.both_count === 1 ? "" : "s"} with both` : "needs tasks with an estimate and logged time"} warn={s.tasks.accuracy !== null && s.tasks.accuracy > 1.3} />
        <Kpi label="On time" value={s.tasks.with_due ? `${s.tasks.on_time}/${s.tasks.with_due}` : "—"} sub="tasks with a due date" />
        <Kpi label="In meetings" value={s.time.meeting_share !== undefined ? `${s.time.meeting_share}%` : "—"} sub={s.time.meeting_minutes !== undefined ? `${formatMinutes(s.time.meeting_minutes)} of ${formatMinutes(s.time.work_minutes ?? 0)}` : undefined} warn={(s.time.meeting_share ?? 0) > 40} />
        <Kpi label="Goals achieved" value={String(goalsAchieved)} sub={`${s.goals.length} goals in this period`} />
        <Kpi label="Evidence · skills" value={`${s.evidence.length} · ${skillsUp}↑`} sub="evidence accepted · skills rated up" />
      </div>

      <div className="review-grid">
        <section className="card panel">
          <h3>Work by project</h3>
          <RankBars items={s.tasks.by_project.map(([name, count, minutes]) => ({ name, minutes, count }))} empty="No completed tasks in this period." />
        </section>
        <section className="card panel">
          <h3>Time with people</h3>
          <RankBars items={(s.time.by_person ?? []).map(([name, minutes, count]) => ({ name, minutes, count }))} empty="No meetings or calls with people recorded." />
        </section>
        {s.goals.length > 0 && (
          <section className="card panel">
            <h3>Goals</h3>
            {s.goals.map((g) => (
              <div key={`${g.title}-${g.period}`} className="review-goal">
                <span className={cx(g.status === "achieved" && "done-text")}>{g.title}</span>
                <span className={cx("chip", g.status === "achieved" ? "green" : g.pace === "behind" ? "orange" : "")}>{g.status === "achieved" ? "achieved" : g.progress === null ? "unmeasured" : `${g.progress}% · ${g.pace}`}</span>
              </div>
            ))}
          </section>
        )}
        {(s.sprints.length > 0 || s.skills.length > 0) && (
          <section className="card panel">
            {s.sprints.length > 0 && <h3>Sprints</h3>}
            {s.sprints.map((sp) => (
              <div key={sp.name} className="review-goal">
                <span>{sp.name}</span>
                <span className="chip">
                  {sp.done}/{sp.committed} committed done
                </span>
              </div>
            ))}
            {s.skills.length > 0 && <h3 style={{ marginTop: s.sprints.length ? 12 : 0 }}>Skills rated</h3>}
            {s.skills.map((k) => (
              <div key={k.name} className="review-goal">
                <span>{k.name}</span>
                <span className={cx("chip", k.from !== null && k.to > k.from && "green")}>{k.from === null ? `rated ${k.to}` : `${k.from} → ${k.to}`}</span>
              </div>
            ))}
          </section>
        )}
      </div>

      {(s.notes.wins.length > 0 || s.notes.learnings.length > 0 || s.notes.blockers.length > 0) && (
        <details className="card panel review-notes">
          <summary>
            From your daily and weekly reviews · {s.notes.wins.length} wins, {s.notes.learnings.length} learnings, {s.notes.blockers.length} blockers
          </summary>
          {(["wins", "learnings", "blockers"] as const).map((k) =>
            s.notes[k].length ? (
              <div key={k}>
                <div className="section-label" style={{ marginTop: 10 }}>
                  {k}
                </div>
                <ul>
                  {s.notes[k].map(([d, t]) => (
                    <li key={`${d}-${t}`}>
                      <span className="faint">{d}</span> {t}
                    </li>
                  ))}
                </ul>
              </div>
            ) : null,
          )}
        </details>
      )}

      {!!draft?.locked && <p className="faint">{leftOutLocked(draft.locked).trim()}</p>}
      {draft && draft.dropped.length > 0 && (
        <details className="dropped-box">
          <summary>
            <Info size={14} /> {draft.dropped.length} AI suggestion(s) left out because they cite no valid item from your records
          </summary>
          <ul>
            {draft.dropped.map(([b, why]) => (
              <li key={b}>
                <XCircle size={12} /> <s>{b}</s> <span className="faint">— {why}</span>
              </li>
            ))}
          </ul>
        </details>
      )}

      {SECTIONS.map((sec) => (
        <SectionEditor key={sec.key} review={r} section={sec} suggestions={draft?.sections[sec.key] ?? []} items={items} onSaved={reload} register={(label, saver) => (saver ? savers.current.set(sec.key, { label, saver }) : savers.current.delete(sec.key))} onUsed={(used) => setDraft((d) => (d ? { ...d, sections: { ...d.sections, [sec.key]: (d.sections[sec.key] ?? []).filter((b) => !used.includes(b)) } } : d))} draftMeta={draft} />
      ))}
      <p className="faint review-foot">
        <FileText size={13} /> Numbers are computed from your own records only. AI suggestions must cite those records; ones that cite nothing valid are left out, and a number that isn't in what a suggestion cites is marked. The number check is approximate: it catches some invented numbers and misses many. Nothing is checked for meaning — read each suggestion against its sources before you use it.
      </p>
    </div>
  );
}

function SectionEditor({
  review,
  section,
  suggestions,
  items,
  onSaved,
  onUsed,
  draftMeta,
  register,
}: {
  review: Review;
  section: (typeof SECTIONS)[number];
  suggestions: string[];
  items: Record<string, string>;
  onSaved: (r: Review) => void;
  onUsed: (used: string[]) => void;
  draftMeta: ReviewDraft | null;
  register: (label: string, saver: FieldSaver | null) => void;
}) {
  const final = review.status === "final";
  const carry = useRef<Partial<Review>>({}); // AI bookkeeping that goes with the next save (Use on a suggestion)
  // Kept on this device until the server has it, sent when the page hides or closes, and never written over text
  // another tab saved meanwhile (both are kept).
  const field = useFieldSaver({
    storageKey: `ppos.review.${review.id}.${section.key}`,
    label: `${section.label} text`,
    server: review[section.key],
    readOnly: final,
    limit: 20_000,
    send: async (v, base, keepalive, keys) => {
      const extra = carry.current;
      const next = await api.updateReview(review.id, { [section.key]: v, base: { [section.key]: base }, ...keys, ...extra }, keepalive);
      carry.current = {};
      onSaved(next);
    },
    fetchServer: async () => (await api.review(review.id))[section.key],
    reopen: async () => onSaved(await api.finalizeReview(review.id, false)),
  });
  const registerRef = useRef(register);
  registerRef.current = register;
  useEffect(() => {
    registerRef.current(section.label, field.saver);
    return () => registerRef.current(section.label, null);
  }, [field.saver, section.label]);
  const text = field.value;
  type Doubt = { text: string; why: string };
  const doubtKey = `ppos.review-doubt.${review.id}.${section.key}`;
  // the doubt stays visible after Use, and after a reload (kept in this browser; dropped once the line is gone from the text)
  const [flaggedUsed, setFlaggedUsedRaw] = useState<Doubt[]>(() => {
    try {
      const saved = JSON.parse(localStorage.getItem(doubtKey) ?? "[]") as Doubt[];
      return saved.filter((d) => review[section.key].includes(d.text));
    } catch {
      return [];
    }
  });
  const setFlaggedUsed = (next: Doubt[] | ((prev: Doubt[]) => Doubt[])) =>
    setFlaggedUsedRaw((prev) => {
      const value = typeof next === "function" ? next(prev) : next;
      try {
        if (value.length) localStorage.setItem(doubtKey, JSON.stringify(value));
        else localStorage.removeItem(doubtKey);
      } catch {
        /* storage may be blocked; the note still shows for this visit */
      }
      return value;
    });
  const use = async (bullets: string[]) => {
    const add = bullets.map((b) => `- ${readableBullet(b, draftMeta?.sources ?? items)}`).join("\n"); // codes go stale; keep what they stand for
    const next = text.trim() ? `${text.trim()}\n${add}` : add;
    if (draftMeta) carry.current = { ai_model: draftMeta.model, ai_template: draftMeta.template };
    await field.setNow(next);
    const carried = bullets.filter((b) => draftMeta?.flags?.[b]).map((b) => ({ text: readableBullet(b, draftMeta?.sources ?? items), why: draftMeta?.flags?.[b] ?? "" }));
    if (carried.length) setFlaggedUsed((prev) => [...prev, ...carried]);
    onUsed(bullets);
  };
  return (
    <section className="review-section">
      <label className="review-section-label" htmlFor={`sec-${section.key}`}>
        {section.label}
      </label>
      {suggestions.length > 0 && (
        <div className="ai-suggestions">
          <div className="section-label">
            <Sparkles size={11} /> Suggested from your records · you decide
          </div>
          {suggestions.map((b) => (
            <div key={b} className="ai-suggestion">
              <span>
                {b.split(/(\[[A-Z]\d+\])/).map((part, i) =>
                  /^\[[A-Z]\d+\]$/.test(part) ? (
                    <span key={i} className="cite" title={items[part.slice(1, -1)] ?? ""}>
                      {part.slice(1, -1)}
                    </span>
                  ) : (
                    <span key={i}>{part}</span>
                  ),
                )}
                {draftMeta?.flags?.[b] && (
                  <span className="chip orange" style={{ marginLeft: 6 }} title={draftMeta.flags[b]}>
                    Number not found in the source
                  </span>
                )}
                {draftMeta?.derived?.[b] && (
                  <span className="chip" style={{ marginLeft: 6 }} title="A number worked out from the sources — check the arithmetic">
                    Derived: {draftMeta.derived[b]}
                  </span>
                )}
              </span>
              <button className="btn sm ghost" onClick={() => void use([b])}>
                Use
              </button>
            </div>
          ))}
          {suggestions.length > 1 && (
            <button className="btn sm" onClick={() => void use(suggestions)}>
              Use all
            </button>
          )}
        </div>
      )}
      <textarea
        id={`sec-${section.key}`}
        className="input review-text"
        rows={Math.max(3, text.split("\n").length + 1)}
        placeholder={section.placeholder}
        ref={field.ref}
        value={text}
        readOnly={final}
        onChange={(e) => field.change(e.target.value)}
        onBlur={() => void field.flush()}
      />
      {flaggedUsed.length > 0 && (
        <div className="review-flag-note" role="note">
          <span>Used from the AI draft with a number not found in the source — check {flaggedUsed.length === 1 ? "it" : "them"}:</span>
          <ul>
            {flaggedUsed.map((f, i) => (
              <li key={i}>
                “{f.text}” <span className="faint">({f.why})</span>
              </li>
            ))}
          </ul>
          <button type="button" className="btn sm ghost" onClick={() => setFlaggedUsed([])}>
            Checked, dismiss
          </button>
        </div>
      )}
    </section>
  );
}
