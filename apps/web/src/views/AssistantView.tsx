import { useQuery, useQueryClient } from "@tanstack/react-query";
import { AlertTriangle, BookOpenText, CalendarClock, CalendarRange, FileText, LayoutDashboard, Loader2, NotebookPen, RefreshCw, Search, ShieldCheck, Sparkles, SquareCheck, Star, Target, Users, Wand2 } from "lucide-react";
import { useEffect, useState } from "react";
import { toast } from "sonner";
import { api } from "../lib/api";
import { invalidateTasks } from "../lib/queries";
import type { AssistantAnswer, AssistantSource, DayPlanProposal } from "../lib/types";
import type { ViewId } from "../lib/ui-store";
import { useUi } from "../lib/ui-store";
import { cx, formatMinutes, isoDay } from "../lib/util";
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
};

// Answers survive leaving the page and coming back, and a reload of this tab (session storage).
function loadAnswers(): AssistantAnswer[] {
  try {
    const raw = sessionStorage.getItem("assistant-answers");
    return raw ? (JSON.parse(raw) as AssistantAnswer[]) : [];
  } catch {
    return [];
  }
}
let savedAnswers: AssistantAnswer[] = loadAnswers();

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
  const [answers, setAnswersState] = useState<AssistantAnswer[]>(savedAnswers);
  const setAnswers = (f: (xs: AssistantAnswer[]) => AssistantAnswer[]) =>
    setAnswersState((xs) => {
      savedAnswers = f(xs);
      try {
        sessionStorage.setItem("assistant-answers", JSON.stringify(savedAnswers));
      } catch {
        /* private window or full storage: answers just aren't kept across a reload */
      }
      return savedAnswers;
    });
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

  const submit = async (mode: "ask" | "search") => {
    const text = q.trim();
    if (text.length < 3) return;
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
      if (mode === "ask") {
        // the model didn't answer: say so plainly and still show what your records contain
        toast.error("The local model didn't answer", { description: (e as Error).message });
        try {
          setResults({ q: text, ...(await api.assistantSearch(text)) });
        } catch {
          /* search failing too: the toast above is enough */
        }
      } else toast.error((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="page assistant-page">
      <header className="page-head">
        <div>
          <h1 className="page-title">Assistant</h1>
          <div className="page-sub">Answers from your own notes, documents, boards, tasks, meetings, people, goals and prompts — the model is asked to cite its sources, and you check them. Runs on your local model only.</div>
        </div>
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
      </header>
      {st?.error && (
        <div className="alert-strip" style={{ marginBottom: 12 }}>
          <AlertTriangle /> Search by meaning stopped: {st.error}
        </div>
      )}

      <div className="assistant-layout">
        <div>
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
              <span className="faint">
                <ShieldCheck size={13} /> Uses only your records on this machine
              </span>
              <button type="button" className="btn sm ghost" disabled={busy || q.trim().length < 3} onClick={() => void submit("search")}>
                <Search /> Search
              </button>
              {ai && (
                <button type="submit" className="btn sm primary" disabled={busy || q.trim().length < 3}>
                  {busy ? <Loader2 className="spin" /> : <Sparkles />} Ask
                </button>
              )}
            </div>
          </form>

          {results && <SearchResults {...results} />}
          {answers.map((a, i) => (
            <AnswerCard key={`${a.question}-${i}`} a={a} />
          ))}
          {!results && answers.length === 0 && (
            <div className="assistant-hints">
              {hints.map((h) => (
                <button key={h} className="filter-chip" onClick={() => setQ(h)}>
                  {h}
                </button>
              ))}
            </div>
          )}
        </div>
        <PlanDayCard enabled={ai} />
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

function PlanDayCard({ enabled }: { enabled: boolean }) {
  const ui = useUi();
  const qc = useQueryClient();
  const [p, setP] = useState<DayPlanProposal | null>(null);
  const [busy, setBusy] = useState(false);
  return (
    <aside className="card plan-card" aria-label="Plan my day">
      <h3>
        <Wand2 size={16} /> Plan my day
      </h3>
      <p className="faint">Proposes up to three top priorities from today’s open, overdue and due tasks. Nothing changes until you approve.</p>
      {!p && (
        <button
          className="btn primary"
          disabled={!enabled || busy}
          title={enabled ? "" : "Turn on Local AI in Settings"}
          onClick={async () => {
            setBusy(true);
            try {
              setP(await api.planDay(isoDay()));
            } catch (e) {
              toast.error((e as Error).message);
            } finally {
              setBusy(false);
            }
          }}
        >
          {busy ? <Loader2 className="spin" /> : <Sparkles />} Propose a plan
        </button>
      )}
      {p && (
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
            <button className="btn ghost" onClick={() => setP(null)}>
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
                  setP(null);
                } catch (e) {
                  toast.error("Couldn't set the priorities", { description: (e as Error).message });
                }
              }}
            >
              <Star /> Approve
            </button>
          </div>
        </div>
      )}
    </aside>
  );
}
