import { useQuery } from "@tanstack/react-query";
import { Loader2, Sparkles } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { ApiError, api, request } from "../../../lib/api";
import type { DrawTextOut, DrawProposalOut, DrawSuggestOut } from "../../../lib/api.gen";
import { unreadable } from "../../../lib/diagramAssist";
import { errorText } from "../../../lib/errors";
import { leftOutLocked } from "../../../lib/leftOut";
import { Waited } from "../../Waited";

const UNUSABLE = "The model's answer could not be used, also on a second try. Your text is unchanged.";

/** One question, asked a second time with what was wrong when the answer cannot be used. */
async function twice<T>(ask: (error: string) => Promise<T>, wrong: (answer: T) => string | null, stopped: () => boolean): Promise<T | null> {
  let error = "";
  for (let attempt = 0; attempt < 2 && !stopped(); attempt++) {
    try {
      const answer = await ask(error);
      const why = wrong(answer);
      if (!why) return answer;
      error = why;
    } catch (e) {
      if (!(e instanceof ApiError && e.status === 502)) throw e; // 502: an answer, but an empty or endless one
      error = "it was empty or too long";
    }
  }
  return null;
}

/** "Say what to draw", above the text of the Draw panel. The local model only ever writes that text: it is read like typed
 *  text, shown with its preview, and nothing is on the board before Place. Not there without a model. */
export function Assist({ boardId, text, now, setText }: { boardId: string; text: string; now: () => string; setText: (t: string) => void }) {
  const ai = useQuery({ queryKey: ["ai-status"], queryFn: api.aiStatus, staleTime: 10_000 });
  const [wish, setWish] = useState("");
  const [busy, setBusy] = useState<"draft" | "suggest" | null>(null);
  const [said, setSaid] = useState<string | null>(null);
  const [mine, setMine] = useState<string | null>(null); // the text before the model's was taken
  const [waiting, setWaiting] = useState<string | null>(null); // an answer that came while the text was being changed
  const [ideas, setIdeas] = useState<DrawProposalOut[]>([]);
  const run = useRef(0);
  const asking = useRef<AbortController | null>(null); // dropped, the model stops too
  useEffect(
    () => () => {
      run.current++; // the panel closed: an answer still on the way is dropped
      asking.current?.abort();
    },
    [],
  );
  // a model at work may miss the check: the line stays, with its Stop button
  if (!busy && (!ai.data?.enabled || !ai.data.reachable)) return null;

  const take = (t: string) => {
    if (mine === null && now().trim()) setMine(now());
    setWaiting(null);
    setText(t);
  };
  const start = (what: "draft" | "suggest") => {
    const mineRun = ++run.current;
    asking.current?.abort();
    asking.current = new AbortController();
    setBusy(what);
    setSaid(null);
    setWaiting(null);
    setIdeas([]);
    return () => run.current !== mineRun;
  };
  const failed = (e: unknown, stopped: () => boolean) => {
    if (stopped()) return;
    setBusy(null);
    setSaid(errorText(e));
  };
  const draft = async () => {
    if (!wish.trim() || busy) return;
    const current = now();
    const stopped = start("draft");
    try {
      const r = await twice(
        (error) => request<DrawTextOut>("POST", `/api/boards/${boardId}/diagram/draft`, { wish: wish.trim(), current, error }, false, true, asking.current!.signal),
        (a) => unreadable(a.text, current),
        stopped,
      );
      if (stopped()) return;
      setBusy(null);
      if (!r) setSaid(UNUSABLE);
      else if (now() !== current) setWaiting(r.text);
      else {
        take(r.text);
        setSaid(`Written by your local model. Check it and change what you like.${leftOutLocked(r.locked)}`);
      }
    } catch (e) {
      failed(e, stopped);
    }
  };
  const suggest = async () => {
    if (busy) return;
    const current = now();
    const stopped = start("suggest");
    const usable = (a: DrawSuggestOut) => a.proposals.filter((p) => p.text !== current.trim() && !unreadable(p.text, current));
    try {
      const r = await twice(
        (error) => request<DrawSuggestOut>("POST", `/api/boards/${boardId}/diagram/suggest`, { current, error }, false, true, asking.current!.signal),
        (a) => (usable(a).length ? null : a.proposals.length ? (unreadable(a.proposals[0]!.text, current) ?? "it is the same diagram") : 'there is no proposal starting with "=== "'),
        stopped,
      );
      if (stopped()) return;
      setBusy(null);
      if (r) {
        setIdeas(usable(r));
        if (r.locked) setSaid(leftOutLocked(r.locked).trim());
      }
      else setSaid("The model had no proposal that could be used. Your text is unchanged.");
    } catch (e) {
      failed(e, stopped);
    }
  };
  const stop = () => {
    run.current++;
    asking.current?.abort();
    setBusy(null);
  };

  return (
    <div className="bd-ask">
      <form
        className="bd-row bd-say"
        onSubmit={(e) => {
          e.preventDefault();
          void draft();
        }}
      >
        <input className="input" aria-label="Say what to draw" placeholder={text.trim() ? "Say what to change" : "Say what to draw"} maxLength={500} value={wish} onChange={(e) => setWish(e.target.value)} />
        <button type="submit" className="btn sm" disabled={!wish.trim() || !!busy} title="Your local model writes the text below. Only your wish and this text are sent to it">
          {busy === "draft" ? <Loader2 className="spin" /> : <Sparkles />} Write it
        </button>
      </form>
      <div role="status" aria-live="polite" className="bd-row bd-said">
        {busy && (
          <>
            <span className="faint">
              Your model is thinking.
              <Waited />
            </span>
            <button type="button" className="btn sm ghost" onClick={stop}>
              Stop
            </button>
          </>
        )}
        {!busy && said && <span className="faint">{said}</span>}
        {!busy && waiting !== null && (
          <>
            <span className="faint">You changed the text meanwhile.</span>
            <button type="button" className="btn sm" onClick={() => take(waiting)}>
              Use the model’s text
            </button>
          </>
        )}
      </div>
      {ideas.length > 0 && (
        <ul className="bd-ideas" aria-label="Proposals">
          {ideas.map((p, n) => (
            <li key={n}>
              <button type="button" className="btn sm" aria-pressed={text === p.text} onClick={() => take(p.text)}>
                {p.title}
              </button>
            </li>
          ))}
        </ul>
      )}
      {(text.trim() || mine !== null) && (
        <div className="bd-row">
          {text.trim() && (
            <button type="button" className="btn sm ghost" disabled={!!busy} onClick={() => void suggest()}>
              {busy === "suggest" ? <Loader2 className="spin" /> : <Sparkles />} Suggest improvements
            </button>
          )}
          {mine !== null && mine !== text && (
            <button
              type="button"
              className="btn sm ghost"
              onClick={() => {
                setText(mine);
                setMine(null);
                setSaid(null);
              }}
            >
              Back to my text
            </button>
          )}
        </div>
      )}
    </div>
  );
}
