/** Quick capture for a line that goes into a note (B-127): where it will go, shown before Enter. */

import { AlertTriangle, ChevronRight, FilePlus2, Lock, NotebookPen, Plus } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { api } from "../lib/api";
import type * as Api from "../lib/api.gen";
import { onUnlocked, requestUnlock } from "../lib/lock";
import { onLockSignal } from "../lib/lockSignal";
import { isNoteLine, keepTargets, lineTarget, lineWords, recentTargets, whereText } from "../lib/noteLine";
import "../styles/note-line.css";

export interface LineChoices {
  note_id?: string;
  under?: number;
  under_text?: string;
  first?: boolean;
  create_note?: boolean;
  create_heading?: boolean;
}

export function useNoteLine(text: string) {
  const on = isNoteLine(text);
  const target = on ? lineTarget(text) : "";
  const [kept, setKept] = useState<{ target: string; choices: LineChoices }>({ target: "", choices: {} });
  // what was picked belongs to the target it was picked for; First or Last stays
  const choices: LineChoices = kept.target === target ? kept.choices : { first: kept.choices.first };
  const [plan, setPlan] = useState<{ text: string; key: string; plan: Api.NoteLinePlanOut } | null>(null);
  const [again, setAgain] = useState(0);
  const ask = (line: string, c: LineChoices = choices): Api.NoteLineIn => ({ text: line, ...c, recent: recentTargets() });
  const askRef = useRef(ask);
  askRef.current = ask;

  useEffect(() => onUnlocked(() => setAgain((n) => n + 1)), []);
  useEffect(() => onLockSignal(() => setAgain((n) => n + 1)), []);
  const key = JSON.stringify(choices);
  useEffect(() => {
    if (!on) return setPlan(null);
    let live = true;
    const t = setTimeout(() => {
      api
        .noteLinePlan(askRef.current(text))
        .then((p) => {
          if (!live) return;
          if (!text.replace(/^\s*>/, "").trim()) keepTargets(p.recent.map((r) => r.id)); // what is locked or gone is forgotten
          setPlan({ text, key, plan: p });
        })
        .catch(() => live && setPlan(null));
    }, 90);
    return () => {
      live = false;
      clearTimeout(t);
    };
  }, [on, text, key, again]);

  return {
    on,
    choices,
    plan: on ? (plan?.plan ?? null) : null,
    ask,
    choose: (c: LineChoices, line = text) => setKept({ target: lineTarget(line), choices: { ...choices, ...c } }),
    pick: (line: string, noteId: string) => setKept({ target: lineTarget(line), choices: { first: choices.first, note_id: noteId } }),
    /** What is on screen for this target and these choices: what Enter means. */
    seen: plan && lineTarget(plan.text) === target && plan.key === key && plan.plan.status === "ready" ? plan.plan : null,
    /** The answer for exactly this text, ready or not. */
    current: plan && plan.text === text && plan.key === key ? plan.plan : null,
  };
}

export function NoteLinePreview({ text, line, setText, focus }: { text: string; line: ReturnType<typeof useNoteLine>; setText: (t: string) => void; focus: () => void }) {
  const p = line.plan;
  if (!p) return null;
  const toTarget = !/^\s*log\s*:/i.test(text);
  const pick = (ref: Api.NoteLineRefOut) => {
    const rest = text.replace(/^\s*>\s*/, "");
    const after = rest.toLowerCase().startsWith(ref.title.toLowerCase()) ? rest.slice(ref.title.length).replace(/^[^:]*:?/, "") : null;
    const words = after !== null ? after.trim() : ref.title.toLowerCase().startsWith(rest.trim().toLowerCase()) ? "" : lineWords(text);
    const next = `>${ref.title}: ${words}`;
    line.pick(next, ref.id);
    setText(next);
    focus();
  };
  const offered = p.recent.length ? p.recent : p.suggestions;
  const known = p.note_id !== null || p.new_note;
  const shown = known && p.status !== "no_note" && p.status !== "locked";
  return (
    <div className="nl" role="group" aria-label="Where the line goes">
      {shown && (
        <p className="nl-where">
          <NotebookPen aria-hidden />
          {whereText(p).map((w, i) => (
            <span key={i}>
              {i > 0 && <ChevronRight aria-hidden />}
              <b>{w}</b>
            </span>
          ))}
        </p>
      )}
      {shown && p.line && <p className="nl-line">{p.line}</p>}
      {shown && (
        <div className="nl-tools">
          {toTarget && p.headings.length > 0 && (
            <label>
              Under
              <select
                className="input"
                aria-label="Under heading"
                value={p.under}
                onChange={(e) => {
                  const under = Number(e.target.value);
                  line.choose({ under, under_text: p.headings[under] ?? "" });
                  focus();
                }}
              >
                <option value={-1}>{p.new_heading ? `new heading “${p.heading}”` : "the whole note"}</option>
                {p.headings.map((h, i) => (
                  <option key={i} value={i}>
                    {h}
                  </option>
                ))}
              </select>
            </label>
          )}
          {!p.new_note && !p.new_heading && (
            <div className="segmented mini" role="group" aria-label="Position">
              {([false, true] as const).map((first) => (
                <button
                  key={String(first)}
                  type="button"
                  aria-pressed={p.first === first}
                  onClick={() => {
                    line.choose({ first });
                    focus();
                  }}
                >
                  {first ? "First" : "Last"}
                </button>
              ))}
            </div>
          )}
        </div>
      )}

      {p.message && (
        <p className={p.status === "typing" ? "nl-hint" : "nl-warn"} role="status">
          {p.status === "locked" ? <Lock aria-hidden /> : p.status !== "typing" && <AlertTriangle aria-hidden />}
          {p.message}
        </p>
      )}
      {p.status === "no_note" && (
        <button type="button" className="btn sm" onClick={() => (line.choose({ create_note: true }), focus())}>
          <FilePlus2 /> Create the note “{p.title}”
        </button>
      )}
      {p.status === "no_heading" && p.new_heading && (
        <button type="button" className="btn sm" onClick={() => (line.choose({ create_heading: true }), focus())}>
          <Plus /> Add the heading “{p.heading}”
        </button>
      )}
      {p.status === "locked" && (
        <button type="button" className="btn sm" onClick={() => void requestUnlock().then(focus)}>
          <Lock /> Unlock…
        </button>
      )}

      {offered.length > 0 && (
        <div className="nl-offered" role="group" aria-label={p.recent.length ? "Used last" : "Notes"}>
          <span>{p.recent.length ? "Used last" : "Notes"}</span>
          {offered.map((r) => (
            <button key={r.id} type="button" className="chip" aria-pressed={r.id === p.note_id} onClick={() => pick(r)}>
              {r.locked && <Lock aria-label="Locked" />}
              {r.title}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
