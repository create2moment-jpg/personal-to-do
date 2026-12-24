/**
 * "Suggest" on the preparation sheet (B-180): questions to ask and lines easily forgotten, from the lines that stand on
 * the sheet. Each names them; + puts it into the owner's own box, nothing goes into the note by itself.
 */
import { Plus, X } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { api } from "../../lib/api";
import type { SheetSuggestOut, SuggestProposalOut } from "../../lib/api.gen";
import { useSuggestion } from "../../lib/suggest";
import { AskButton, Doubt, Failed, useModelReady, whatGoes, Working } from "./Suggest";

interface Props {
  of: { meeting_id: string } | { person_id: string };
  /** The box the sheet keeps its own lines in: another one is another occasion. */
  box: string;
  /** Keys of the lines standing on the sheet, and how many lines that is with the owner's own. */
  keys: string[];
  count: number;
  /** Keys of every line on the sheet: a proposal of a line that left it goes too. */
  onSheet: Set<string>;
  /** Sends what the box holds, so that the server reads it. */
  flush: () => Promise<unknown>;
  add: ((text: string) => void) | null; // null: there is no box to add to
}

export function SheetSuggest({ of, box, keys, count, onSheet, flush, add }: Props) {
  const ready = useModelReady();
  const s = useSuggestion<SheetSuggestOut>();
  const [told, setTold] = useState(false);
  const root = useRef<HTMLDivElement | null>(null);
  const { clear } = s;
  useEffect(() => clear, [box, clear]);
  if (!ready?.ready) return null;
  const ask = () =>
    void s.run(async (signal) => {
      await flush();
      return api.suggestSheet({ ...of, keys }, signal);
    });
  const stands = (p: SuggestProposalOut) => p.sources.every((x) => !x.key || onSheet.has(x.key));
  const gone = (list: "questions" | "forgotten", p: SuggestProposalOut) => {
    // the focus goes to the proposal that moves up, or back to the button
    const rows = [...(root.current?.querySelectorAll<HTMLElement>(".sug-item") ?? [])];
    const at = rows.findIndex((r) => r.contains(document.activeElement));
    s.change((now) => ({ ...now, [list]: now[list].filter((x) => x !== p) }));
    requestAnimationFrame(() => {
      const left = [...(root.current?.querySelectorAll<HTMLElement>(".sug-item") ?? [])];
      (left[Math.min(Math.max(at, 0), left.length - 1)]?.querySelector("button") ?? root.current?.querySelector<HTMLElement>(".sug-ask"))?.focus();
    });
  };
  const r = s.result;
  const list = (name: "questions" | "forgotten", title: string) => {
    const shown = r ? r[name].filter(stands) : [];
    return (
      shown.length > 0 && (
        <section aria-label={title}>
          <h4>{title}</h4>
          <ul className="sug-list">
            {shown.map((p) => (
              <Proposal key={p.text} proposal={p} onDismiss={() => gone(name, p)} onAdd={add ? () => (add(p.text), gone(name, p)) : null} />
            ))}
          </ul>
        </section>
      )
    );
  };
  return (
    <div ref={root} className="sug-sheet">
      <div className="sug-bar">
        <AskButton busy={s.busy} disabled={!count} onAsk={ask} onStop={s.clear} />
        {s.busy ? (
          <Working model={ready.model} />
        ) : (
          <button type="button" className="link-btn sug-what" aria-expanded={told} onClick={() => setTold(!told)}>
            What is sent?
          </button>
        )}
      </div>
      {told && !s.busy && <p className="faint sug-told">{whatGoes(count, ready.model)}</p>}
      {s.error && <Failed>{s.error}</Failed>}
      {r && (
        <div className="sug-result" role="region" aria-label="Proposals">
          <p className="faint sug-from">Proposed by {r.model || "the local model"}. Check before you use it.</p>
          {list("questions", "Questions to ask")}
          {list("forgotten", "Easily forgotten")}
          {!r.questions.some(stands) && !r.forgotten.some(stands) && <p className="faint">Nothing to propose from these lines.</p>}
          {r.note && <p className="faint sug-note">{r.note}</p>}
          {r.not_read > 0 && <p className="faint sug-note">Only the first {r.sent} lines were read.</p>}
        </div>
      )}
    </div>
  );
}

function Proposal({ proposal, onAdd, onDismiss }: { proposal: SuggestProposalOut; onAdd: (() => void) | null; onDismiss: () => void }) {
  const [open, setOpen] = useState(false);
  return (
    <li className="sug-item">
      <div className="sug-row">
        <button type="button" className="sug-text" aria-expanded={open} title="Show the lines it comes from" onClick={() => setOpen(!open)}>
          <span>{proposal.text}</span>
          <span className="faint sug-of">
            from {proposal.sources.length === 1 ? "1 line" : `${proposal.sources.length} lines`}
          </span>
        </button>
        {onAdd && (
          <button type="button" className="btn icon sm ghost" aria-label={`Add to your own lines: ${proposal.text}`} title="Add to your own lines" onClick={onAdd}>
            <Plus />
          </button>
        )}
        <button type="button" className="btn icon sm ghost" aria-label={`Dismiss: ${proposal.text}`} title="Dismiss" onClick={onDismiss}>
          <X />
        </button>
      </div>
      <Doubt flag={proposal.flag} />
      {open && (
        <ul className="sug-sources">
          {proposal.sources.map((x, i) => (
            <li key={`${x.key}:${i}`}>
              {x.text}
              {!x.key && <span className="faint"> (your own line)</span>}
            </li>
          ))}
        </ul>
      )}
    </li>
  );
}
