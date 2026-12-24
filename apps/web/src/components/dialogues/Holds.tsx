/**
 * What the period holds (B-180): read from the records, by project or by goal. Each line opens its source and can be
 * taken over into "What I bring"; nothing is taken for the owner, and nobody is judged.
 */
import { useQuery } from "@tanstack/react-query";
import { Brain, Check, CheckSquare, FileText, Library, type LucideIcon, Plus, Quote, Star, Target } from "lucide-react";
import { type ReactNode, useState } from "react";
import { api } from "../../lib/api";
import type { DialogueOut, HoldsLineOut, HoldsOut } from "../../lib/api.gen";
import { errorText } from "../../lib/errors";
import { useUi } from "../../lib/ui-store";
import { cx, friendlyDate } from "../../lib/util";

export interface Choosing {
  chosen: Set<string>; // keys of the lines in "What I bring"
  add: ((line: HoldsLineOut) => void) | null; // null: nothing can be added (locked)
}

const ICON: Record<HoldsLineOut["kind"], LucideIcon> = { task: CheckSquare, evidence: Quote, skill: Brain, goal: Target, document: Library, note: FileText, review: FileText };
const OPENS: Record<HoldsLineOut["kind"], string> = { task: "task", evidence: "document", skill: "skills", goal: "goals", document: "document", note: "note", review: "review" };
const TAG: Record<string, string> = { starred: "starred", story: "story", epic: "epic", initiative: "initiative", open: "open", done: "done", reached: "reached" };

export function Holds({ dialogue, choosing }: { dialogue: DialogueOut; choosing: Choosing }) {
  const [by, setBy] = useState<"project" | "goal">("project");
  const { data, error } = useQuery({
    queryKey: ["dialogue-holds", dialogue.id, dialogue.period_from, dialogue.period_to, dialogue.review_id],
    queryFn: () => api.dialogueHolds(dialogue.id),
    staleTime: 0,
    refetchOnMount: "always",
  });
  return (
    <section className="card panel dlg-holds" aria-label="What the period holds">
      <header className="dlg-card-head">
        <h2>What the period holds</h2>
        <div className="segmented" role="group" aria-label="Grouped">
          <button type="button" aria-pressed={by === "project"} onClick={() => setBy("project")}>
            By project
          </button>
          <button type="button" aria-pressed={by === "goal"} onClick={() => setBy("goal")}>
            By goal
          </button>
        </div>
      </header>
      {error ? <p className="faint">{errorText(error)}</p> : !data ? <p className="faint">Loading…</p> : <Body id={dialogue.id} holds={data} by={by} choosing={choosing} />}
      {data && <CannotKnow dialogue={dialogue} holds={data} />}
    </section>
  );
}

function CannotKnow({ dialogue, holds }: { dialogue: DialogueOut; holds: HoldsOut }) {
  const since = holds.recorded_since;
  return (
    <p className="dlg-cannot faint">
      Only what is recorded in Personal OS from {friendlyDate(dialogue.period_from)} to {friendlyDate(dialogue.period_to)}: work done outside it is not here.
      {since ? ` The first entry of all is from ${friendlyDate(since)}; before that there is nothing.` : " Nothing is recorded yet."} A task counts on the day it was marked done, evidence on the day it was recorded or last changed, and who a task is with is known as it is now, not who had it before. Handed over lists what was handed over, changed or finished in these days.
    </p>
  );
}

function Body({ id, holds, by, choosing }: { id: string; holds: HoldsOut; by: "project" | "goal"; choosing: Choosing }) {
  const rows = (lines: HoldsLineOut[]) => <Lines lines={lines} choosing={choosing} />;
  const empty = !holds.projects.length && !holds.goals.length && !holds.evidence.length && !holds.skills.length && !holds.feedback.length && !holds.handed.length && !holds.review.length;
  if (empty) return <p className="faint">Nothing is recorded for these days. You can still write your own lines.</p>;
  const loose = (l: HoldsLineOut) => !l.goals.length;
  const evidence = by === "goal" ? holds.evidence.filter(loose) : holds.evidence;
  const skills = by === "goal" ? holds.skills.filter(loose) : holds.skills;
  const untied = by === "goal" ? holds.projects.flatMap((p) => [...p.lines, ...p.stories]).filter(loose) : [];
  return (
    <>
      {by === "project" ? (
        <>
          {holds.goals.length > 0 && <Part title="Goals">{rows(holds.goals.map((g) => g.goal))}</Part>}
          {holds.projects.map((p) => (
            <Part key={p.id} title={`${p.emoji ? `${p.emoji} ` : ""}${p.name}`} label={p.name} side={`${p.done} ${p.done === 1 ? "task" : "tasks"} done`}>
              <Bars weeks={holds.weeks} values={p.weeks} what="Tasks done" />
              {p.meetings.some(Boolean) && <Bars weeks={holds.weeks} values={p.meetings} what="Meetings held" />}
              {rows(p.stories)}
              <WithAll id={id} of="project" which={p.id} lines={p.lines} total={p.done} choosing={choosing} />
            </Part>
          ))}
        </>
      ) : (
        <>
          {holds.goals.map((g) => (
            <Part key={g.goal.ref} title={g.goal.text} side={`${g.done} ${g.done === 1 ? "task" : "tasks"} done`}>
              {rows([g.goal])}
              <WithAll id={id} of="goal" which={g.goal.ref} lines={g.lines} total={g.done} choosing={choosing} />
              {rows([...holds.evidence, ...holds.skills].filter((l) => l.goals.includes(g.goal.ref)))}
            </Part>
          ))}
          {untied.length > 0 && (
            <Part title="Not tied to a goal" side="the largest of each project">
              {rows(untied)}
            </Part>
          )}
        </>
      )}
      {evidence.length > 0 && (
        <Part title="Evidence" side={holds.evidence_total > holds.evidence.length ? `the latest ${holds.evidence.length} of ${holds.evidence_total}` : undefined}>
          {rows(evidence)}
        </Part>
      )}
      {skills.length > 0 && <Part title="Skills rated">{rows(skills)}</Part>}
      {holds.feedback.length > 0 && <Part title="Feedback">{rows(holds.feedback)}</Part>}
      {holds.review.length > 0 && <Part title={`From your review${holds.review_label ? `, ${holds.review_label}` : ""}`}>{rows(holds.review)}</Part>}
      {holds.handed.length > 0 && (
        <Part title="Handed over">
          {holds.handed.map((p) => (
            <div key={p.person_id} className="dlg-handed">
              <h4>{p.name}</h4>
              <WithAll id={id} of="person" which={p.person_id} lines={p.lines} total={p.total} choosing={choosing} />
            </div>
          ))}
        </Part>
      )}
    </>
  );
}

function Part({ title, label, side, children }: { title: string; label?: string; side?: string; children: ReactNode }) {
  return (
    <section className="dlg-part" aria-label={label ?? title}>
      <h3>
        {title}
        {side && <span className="faint">{side}</span>}
      </h3>
      {children}
    </section>
  );
}

/** The weeks of the period as small bars, as on a project's page. */
function Bars({ weeks, values, what }: { weeks: string[]; values: number[]; what: string }) {
  const max = Math.max(1, ...values);
  const total = values.reduce((a, b) => a + b, 0);
  return (
    <div className="dlg-weeks">
      <span className="faint">{what}</span>
      <span className="dlg-bars" role="img" aria-label={`${what}, week by week: ${total} in ${values.filter(Boolean).length} of ${weeks.length} weeks`}>
        {values.map((v, i) => (
          <i key={weeks[i]} style={{ height: `${(v / max) * 100}%` }} title={`Week of ${friendlyDate(weeks[i]!)}: ${v}`} />
        ))}
      </span>
    </div>
  );
}

function WithAll({ id, of, which, lines, total, choosing }: { id: string; of: "project" | "goal" | "person"; which: string; lines: HoldsLineOut[]; total: number; choosing: Choosing }) {
  const [all, setAll] = useState(false);
  const q = useQuery({ queryKey: ["dialogue-holds", id, "all", of, which], queryFn: () => api.dialogueAll(id, of, which), enabled: all, staleTime: 0 });
  return (
    <>
      <Lines lines={all && q.data ? q.data.lines : lines} choosing={choosing} />
      {total > lines.length && (
        <button type="button" className="btn sm ghost dlg-all" aria-expanded={all} onClick={() => setAll(!all)}>
          {all ? "Show fewer" : of === "person" ? "Show all" : `Show all ${total}`}
        </button>
      )}
      {all && q.data && q.data.total > q.data.lines.length && <p className="faint">The first {q.data.lines.length} are listed.</p>}
    </>
  );
}

function Lines({ lines, choosing }: { lines: HoldsLineOut[]; choosing: Choosing }) {
  if (!lines.length) return null;
  return (
    <ul className="dlg-lines">
      {lines.map((l) => (
        <Line key={l.key} line={l} choosing={choosing} />
      ))}
    </ul>
  );
}

function Line({ line, choosing }: { line: HoldsLineOut; choosing: Choosing }) {
  const ui = useUi();
  const Icon = line.tag === "starred" ? Star : ICON[line.kind];
  const chosen = choosing.chosen.has(line.key);
  const open = () => {
    if (line.kind === "task") ui.openTask(line.target);
    else if (line.kind === "evidence" || line.kind === "document") ui.navigate("knowledge", line.target);
    else if (line.kind === "skill") ui.navigate("skills");
    else if (line.kind === "goal") ui.navigate("goals");
    else if (line.kind === "note") ui.navigate("notes", line.target);
    else ui.navigate("reviews", line.target);
  };
  // handed over: since when, and nothing else
  const sub = line.tag === "handed" ? line.at && `since ${friendlyDate(line.at)}` : [TAG[line.tag], line.detail, line.at && friendlyDate(line.at)].filter(Boolean).join(" · ");
  return (
    <li className="dlg-line">
      <button type="button" className="dlg-open" onClick={open} title={`Open the ${OPENS[line.kind]}`}>
        <Icon aria-hidden />
        <span>
          <span className="dlg-text">{line.text}</span>
          {sub && <span className="faint dlg-sub">{sub}</span>}
        </span>
      </button>
      {choosing.add && (
        <button
          type="button"
          className={cx("btn icon sm ghost dlg-take", chosen && "on")}
          aria-disabled={chosen}
          aria-label={`${chosen ? "Chosen" : "Bring"}: ${line.text}`}
          title={chosen ? "In What I bring" : "Add to What I bring"}
          onClick={() => !chosen && choosing.add!(line)}
        >
          {chosen ? <Check /> : <Plus />}
        </button>
      )}
    </li>
  );
}

