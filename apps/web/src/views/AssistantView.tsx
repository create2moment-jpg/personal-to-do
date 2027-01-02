import { useQuery, useQueryClient } from "@tanstack/react-query";
import { AlertTriangle, BookOpenText, CalendarClock, CalendarRange, FileText, LayoutDashboard, Loader2, NotebookPen, RefreshCw, Search, ShieldCheck, Sparkles, Square, SquareCheck, Star, Target, Users, Wand2 } from "lucide-react";
import { useEffect, useState, useSyncExternalStore } from "react";
import { toast } from "sonner";
import { JobChips, Pick, Progress, useLookups } from "../components/ask/Lookups";
import { api } from "../lib/api";
import { ask, askStore } from "../lib/ask";
import { keepAnswers, loadAnswers, onAnswersForgotten } from "../lib/assistantAnswers";
import { invalidateTasks } from "../lib/queries";
import type { AssistantAnswer, AssistantSource, DayPlanProposal } from "../lib/types";
import type { ViewId } from "../lib/ui-store";
import { useUi } from "../lib/ui-store";
import { cx, formatMinutes, isoDay } from "../lib/util";
import "../styles/ask.css";
import "../styles/work-growth.css";

const KIND: Record<AssistantSource["kind"], { label: string; icon: typeof FileText }> = {
  note: { label: "Note", icon: NotebookPen },
  page: { label: "Prompt", icon: BookOpenText },
  chunk: { label: "Document", icon: FileText },
  board: { label: "Board", icon: LayoutDashboard },
  task: { label: "Task", icon: SquareCheck },
  meeting: { label: "Meeting", icon: CalendarClock },
  person: { label: "Person", icon: Users },
  goal: { label: "Goal", icon: Target },
  review: { label: "Review", icon: CalendarRange },
  skill: { label: "Skill", icon: Target },
  evidence: { label: "Career evidence", icon: FileText },
  day: { label: "Day", icon: CalendarRange },
};

function useOpenSource() {
  const ui = useUi();
  return (s: AssistantSource) => {
    const [view, ...rest] = s.link.split("/");
    const arg = rest.join("/");
    if (view === "task") ui.openTask(arg);
    else ui.navigate(view as ViewId, arg);
  };
}

export function AssistantView({ initialQuestion }: { initialQuestion?: string } = {}) {
  const qc = useQueryClient();
  const { data: st } = useQuery({ queryKey: ["assistant-status"], queryFn: api.assistantStatus, refetchInterval: (q) => (q.state.data?.running ? 1500 : false) });
  const [q, setQ] = useState(initialQuestion ?? "");
  useEffect(() => {
    if (initialQuestion) setQ(initialQuestion); // from the Assistant gadget
  }, [initialQuestion]);
  const [busy, setBusy] = useState(false);
  const [answers, setAnswersState] = useState<AssistantAnswer[]>(loadAnswers);
  const setAnswers = (f: (xs: AssistantAnswer[]) => AssistantAnswer[]) =>
    setAnswersState((xs) => {
      const next = f(xs);
      keepAnswers(next);
      return next;
    });
  useEffect(() => onAnswersForgotten(() => setAnswersState([])), []);
  const { data: aiStatus } = useQuery({ queryKey: ["ai-status"], queryFn: api.aiStatus, refetchInterval: 20_000 });
  const { data: people = [] } = useQuery({ queryKey: ["people-overview"], queryFn: api.peopleOverview });
  const { data: health } = useQuery({ queryKey: ["health"], queryFn: api.health, staleTime: 60_000 });
  const [results, setResults] = useState<{ q: string; sources: AssistantSource[]; semantic: boolean } | null>(null);
  const ai = st?.ai ?? false;
  const unreachable = ai && aiStatus !== undefined && !aiStatus.reachable;
  const hints = [
    "What did I decide last week?",
    "Which tasks are blocked and why?",
    "What skills am I weakest at?",
    "What are my goals?",
    ...(people[0] ? [`When did I last meet ${people[0].name}?`] : []),
    ...(health?.demo ? ["What did I decide about hybrid retrieval?", "Summarise my notes on the eval harness"] : []),
  ];

  // "Ask and prepare": off or without a local model there is no trace of it, and Ask is the single question
  const askStatus = useQuery({ queryKey: ["ask-status"], queryFn: ask.status, staleTime: 0, refetchOnMount: "always" });
  const lookups = !!askStatus.data?.on && !askStatus.data.why;
  const known = !askStatus.isPending;
  const kept = useSyncExternalStore(askStore.subscribe, askStore.get);
  const looking = useLookups((a) => setAnswers((xs) => [a, ...xs].slice(0, 10)));
  const [job, setJob] = useState<"" | "meeting" | "notes">("");
  const [day, setDay] = useState<DayPlanProposal | null>(null);
  const [planning, setPlanning] = useState(false);

  const searchInstead = async (text: string, why: string) => {
    // the model didn't answer: say so plainly and still show what your records contain
    toast.error("The local model didn't answer", { description: why });
    try {
      setResults({ q: text, ...(await api.assistantSearch(text)) });
    } catch {
      /* search failing too: the toast above is enough */
    }
  };

  const submit = async (mode: "ask" | "search", text = q.trim()) => {
    if (text.length < 3 || busy || looking.busy || (mode === "ask" && !known)) return;
    if (mode === "ask" && lookups) {
      setResults(null);
      looking.question(text, (why) => void searchInstead(text, why));
      return;
    }
    setBusy(true);
    try {
      if (mode === "ask") {
        const a = await api.ask(text);
        setAnswers((xs) => [a, ...xs].slice(0, 10));
        setResults(null);
      } else {
        const r = await api.assistantSearch(text);
        setResults({ q: text, ...r });
      }
    } catch (e) {
      if (mode === "ask") await searchInstead(text, (e as Error).message);
      else toast.error((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  // a question from the command menu
  useEffect(() => {
    if (!known) return;
    const fromMenu = () => {
      const question = askStore.take();
      if (!question) return;
      setQ(question);
      void submit("ask", question);
    };
    fromMenu();
    return askStore.subscribe(fromMenu);
  }, [known, lookups]); // eslint-disable-line react-hooks/exhaustive-deps

  // nothing asked yet: the box waits in the middle of the page with what can be asked
  const resting = !results && answers.length === 0 && !day && !(lookups && (kept.plan || kept.looked.length || looking.busy));

  const planMyDay = async () => {
    setPlanning(true);
    try {
      setDay(await api.planDay(isoDay()));
    } catch (e) {
      toast.error((e as Error).message);
    } finally {
      setPlanning(false);
    }
  };

  const planButton = (className: string) => (
    <button className={className} disabled={!ai || planning} title={ai ? "Up to three top priorities from today’s tasks; nothing changes until you approve" : "Turn on Local AI in Settings"} onClick={() => void planMyDay()}>
      {planning && <Loader2 size={13} className="spin" />} Plan my day
    </button>
  );

  return (
    <div className={cx("page assistant-page", resting && "resting")}>
      <header className="page-head">
        <div>
          <h1 className="page-title">Assistant</h1>
          <div className="page-sub">Answers from your own records, with sources.</div>
        </div>
      </header>
      {st?.error && (
        <div className="alert-strip" style={{ marginBottom: 12 }}>
          <AlertTriangle /> Search by meaning stopped: {st.error}
        </div>
      )}

      <div className="assistant-column">
        <form
          className="card ask-box"
          onSubmit={(e) => {
            e.preventDefault();
            void submit(ai ? "ask" : "search");
          }}
        >
          <textarea
            className="ask-input"
            rows={2}
            value={q}
            maxLength={2000}
            placeholder={ai ? "Ask about your work — e.g. What did I decide last week?" : "Search everything you've written — notes, documents, boards, tasks, meetings, prompts"}
            aria-label="Ask the assistant"
            onChange={(e) => setQ(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter" && !e.shiftKey) {
                e.preventDefault();
                void submit(ai ? "ask" : "search");
              }
            }}
          />
          <div className="ask-actions">
            <span className="faint" title="The model is asked to cite its sources, and you check them. Runs on your local model only.">
              <ShieldCheck size={13} /> Uses only your records on this machine
            </span>
            <div className="assistant-status">
              <span className={cx("chip", ai && !unreachable ? "green" : unreachable ? "orange" : "")} title={unreachable ? "The model server isn't answering — start it, or check Settings → Local AI" : undefined}>
                {!ai ? "Local AI off" : unreachable ? "Local AI unreachable" : "Local AI on"}
              </span>
              {st && (
                <span className={cx("chip", st.model ? "accent" : "")} title={st.model ? `Embedding model: ${st.model}` : "Set an embedding model in Settings → Local AI"}>
                  {st.model ? `Search by meaning · ${st.indexed}/${st.total}` : "Keyword search"}
                  {st.running && <Loader2 className="spin" />}
                </span>
              )}
              {st?.model && (
                <button
                  type="button"
                  className="btn icon sm ghost"
                  aria-label="Update the search index"
                  title="Update the search index"
                  onClick={async () => {
                    await api.assistantIndex();
                    void qc.invalidateQueries({ queryKey: ["assistant-status"] });
                  }}
                >
                  <RefreshCw />
                </button>
              )}
            </div>
            <button type="button" className="btn sm ghost" disabled={busy || looking.busy || q.trim().length < 3} onClick={() => void submit("search")}>
              <Search /> Search
            </button>
            {looking.busy ? (
              <button key="stop" type="button" className="btn sm" onClick={looking.stop}>
                <Square /> Stop
              </button>
            ) : (
              ai && (
                <button key="ask" type="submit" className="btn sm primary" disabled={busy || !known || q.trim().length < 3}>
                  {busy ? <Loader2 className="spin" /> : <Sparkles />} Ask
                </button>
              )
            )}
          </div>
        </form>
        {askStatus.data?.why && <p className="ask-why">{askStatus.data.why}</p>}
        <div className="ask-jobs">
          {lookups && <JobChips job={job} setJob={setJob} busy={looking.busy} prepare={looking.prepare} />}
          {!resting && planButton("filter-chip")}
        </div>
        {lookups && job && <Pick job={job} busy={looking.busy} start={(body) => (setJob(""), looking.prepare(body))} />}
        {resting && (
          <div className="assistant-hints">
            {planButton("hint plan")}
            {hints.map((h) => (
              <button key={h} className="hint" onClick={() => setQ(h)}>
                {h}
              </button>
            ))}
          </div>
        )}
        {day && <DayPlan p={day} onClose={() => setDay(null)} />}
        {lookups && <Progress busy={looking.busy} />}
        {results && <SearchResults {...results} />}
        {answers.map((a, i) => (
          <AnswerCard key={`${a.question}-${i}`} a={a} />
        ))}
      </div>
    </div>
  );
}

function AnswerCard({ a }: { a: AssistantAnswer }) {
  const open = useOpenSource();
  const [focus, setFocus] = useState<number | null>(null);
  const cited = new Set(a.cited);
  return (
    <article className="card answer-card" aria-label={`Answer: ${a.question}`}>
      <div className="answer-q">{a.question}</div>
      <div className="answer-text">
        {answerSegments(a).map((seg, si) => (
          <span key={si} className={cx(isFlagged(seg.status) && "sent-flag", seg.shared && "sent-shared")} title={sentenceTitle(seg)}>
            {seg.text.split(/(\[\^?\d{1,2}(?:\s*[,;]\s*\^?\d{1,2})*\]|\(\s*sources?\s+\d{1,2}(?:\s*[,&]\s*\d{1,2})*\s*\))/i).flatMap((part, i) => {
              const ms = /^[[(]/.test(part) && /\d/.test(part) ? part.match(/\d{1,2}/g) : null;
              if (!ms) return [<span key={i}>{part}</span>];
              return ms.map((d, j) => {
                const n = Number(d);
                const ok = n >= 1 && n <= a.sources.length;
                return (
                  <button key={`${i}-${j}`} className={cx("cite", !ok && "bad")} title={ok ? a.sources[n - 1]!.title : "This source does not exist"} onMouseEnter={() => ok && setFocus(n)} onMouseLeave={() => setFocus(null)} onClick={() => ok && open(a.sources[n - 1]!)}>
                    {n}
                  </button>
                );
              });
            })}
            {isFlagged(seg.status) && <span className="answer-flag" title="A rough check, not a verdict: it can be wrong either way">{FLAG_LABEL[seg.status]}</span>}{" "}
          </span>
        ))}
      </div>
      <div className={cx("grounding", a.attention > 0 || a.invalid.length > 0 ? "warn" : "neutral")}>
        {a.attention > 0 || a.invalid.length > 0 ? <AlertTriangle size={14} /> : <BookOpenText size={14} />}
        {a.sources.length === 0
          ? "Nothing in your records matched."
          : a.cited.length === 0
            ? "No citations — treat this answer with care"
            : `Sources cited for ${a.cited_sentences} of ${a.factual} sentence${a.factual === 1 ? "" : "s"} — check them against the sources${a.shared ? `. ${a.shared} plain sentence${a.shared === 1 ? " shares" : "s share"} the citation ending its paragraph (not counted)` : ""}${a.attention > 0 ? `. ${a.attention} sentence${a.attention === 1 ? " needs" : "s need"} attention (highlighted)` : ""}`}
        <span className="faint" title="The number check is a rough structural aid: it catches some invented numbers and misses many, and it often flags correct ones (roughly 1 in 5).">
          {a.sources.length > 0 && a.cited.length > 0 ? " · this check is approximate" : ""}
          {a.model ? ` · ${a.model}` : ""}
          {a.sources.length > 0 ? (a.semantic ? " · keyword + meaning" : " · keyword search") : ""}
        </span>
      </div>
      {answerSegments(a).some((s) => s.evidence?.length || s.derived?.length) && (
        <details className="answer-evidence">
          <summary>Show the source sentences next to each claim</summary>
          <ul>
            {answerSegments(a)
              .filter((s) => s.evidence?.length || s.derived?.length)
              .map((s, i) => (
                <li key={i} className={cx(isFlagged(s.status) && "bad")}>
                  <span className="ae-claim">{s.text.replace(/\[\^?\d[^\]]*\]/g, "").trim()}</span>
                  {s.evidence?.map(([n, t]) => (
                    <span key={n} className="ae-src">
                      <span className="cite">{n}</span> {t}
                    </span>
                  ))}
                  {isFlagged(s.status) && s.reason && <span className="ae-why">{s.reason}</span>}
                  {s.derived?.map((d) => (
                    <span key={d} className="ae-why">
                      Worked out from the sources: {d} — check the arithmetic
                    </span>
                  ))}
                </li>
              ))}
          </ul>
          <p className="faint ae-why">Best match by shared words — it may not be the sentence the answer relied on. Read the source.</p>
        </details>
      )}
      {a.sources.length > 0 && (
        <div className="source-list">
          {a.sources.map((s) => (
            <SourceCard key={`${s.kind}-${s.id}`} s={s} dim={!cited.has(s.n)} focus={focus === s.n} />
          ))}
        </div>
      )}
    </article>
  );
}

/** The answer as segments; older cached answers without per-sentence checks show as one piece. */
const FLAG_LABEL: Record<string, string> = {
  uncited: "No source cited",
  invalid_citation: "Source doesn’t exist",
  number_missing: "Number not found in the source",
};
const isFlagged = (status: string) => status in FLAG_LABEL;
function sentenceTitle(seg: AssistantAnswer["sentences"][number]): string | undefined {
  if (isFlagged(seg.status)) return seg.reason || FLAG_LABEL[seg.status];
  if (seg.shared) return "No citation of its own: it shares the one at the end of the paragraph, so it is not counted as cited";
  if (seg.derived?.length) return `Worked out from the sources: ${seg.derived.join("; ")}`;
  return seg.evidence?.length ? `Best matching source sentence [${seg.evidence[0]![0]}]: ${seg.evidence[0]![1]}` : undefined;
}

function answerSegments(a: AssistantAnswer): AssistantAnswer["sentences"] {
  return a.sentences?.length ? a.sentences : [{ text: a.text, cites: a.cited, status: "cited" }];
}

function SourceCard({ s, dim, focus }: { s: AssistantSource; dim?: boolean; focus?: boolean }) {
  const open = useOpenSource();
  const K = KIND[s.kind];
  return (
    <button className={cx("source", dim && "dim", focus && "focus")} onClick={() => open(s)}>
      <span className="source-head">
        {s.n > 0 && <span className="cite">{s.n}</span>}
        <K.icon size={13} /> <strong>{s.title}</strong>
        <span className="faint">{K.label}</span>
        {s.via.map((v) => (
          <span key={v} className="chip" style={{ height: "1.05rem", fontSize: "0.7rem" }}>
            {v}
          </span>
        ))}
      </span>
      <span className="source-text">{s.text.length > 220 ? `${s.text.slice(0, 219)}…` : s.text}</span>
    </button>
  );
}

function SearchResults({ q, sources, semantic }: { q: string; sources: AssistantSource[]; semantic: boolean }) {
  return (
    <section className="search-results" aria-label="Search results">
      <div className="section-label">
        {sources.length} result{sources.length === 1 ? "" : "s"} for “{q}” · {semantic ? "keyword + meaning" : "keyword"}
      </div>
      {sources.map((s) => (
        <SourceCard key={`${s.kind}-${s.id}`} s={s} />
      ))}
      {sources.length === 0 && <div className="faint">Nothing matched.</div>}
    </section>
  );
}

/** What "Plan my day" proposes: nothing changes until it is approved. */
function DayPlan({ p, onClose }: { p: DayPlanProposal; onClose: () => void }) {
  const ui = useUi();
  const qc = useQueryClient();
  return (
    <section className="card plan-card" aria-label="Plan my day">
      <h3>
        <Wand2 size={16} /> Plan my day
      </h3>
      <p className="faint">Proposes up to three top priorities from today’s open, overdue and due tasks. Nothing changes until you approve.</p>
        <div className="plan-proposal">
          <div className="faint" style={{ fontSize: "0.82rem" }}>
            Capacity {formatMinutes(p.capacity_minutes)} · meetings {formatMinutes(p.meeting_minutes)}
          </div>
          <ol>
            {p.top.map((t) => (
              <li key={t.id}>
                <button className="link-btn" onClick={() => ui.openTask(t.id)}>
                  {t.title}
                </button>
                {t.why && <div className="faint">{t.why}</div>}
              </li>
            ))}
          </ol>
          {p.note && (
            <p className="plan-note">
              <span className="plan-note-label">Model’s note — not checked against your records</span>
              {p.note}
            </p>
          )}
          {p.dropped.length > 0 && (
            <div className="faint" style={{ fontSize: "0.8rem" }}>
              <AlertTriangle size={12} /> {p.dropped.length} suggestion(s) ignored — not in your task list
            </div>
          )}
          {p.current_top.length > 0 && (
            <div className="faint" style={{ fontSize: "0.8rem" }}>
              Replaces today’s current top: {p.current_top.map((t) => t.title).join(", ")}
            </div>
          )}
          <div className="plan-actions">
            <button className="btn ghost" onClick={() => onClose()}>
              Dismiss
            </button>
            <button
              className="btn primary"
              disabled={p.top.length === 0}
              onClick={async () => {
                try {
                  await api.applyDayPlan(p.day, p.top.map((t) => t.id));
                  invalidateTasks(qc);
                  toast.success("Today’s top priorities set ⭐", { action: { label: "Open Today", onClick: () => ui.navigate("today") } });
                  onClose();
                } catch (e) {
                  toast.error("Couldn't set the priorities", { description: (e as Error).message });
                }
              }}
            >
              <Star /> Approve
            </button>
          </div>
        </div>
    </section>
  );
}
