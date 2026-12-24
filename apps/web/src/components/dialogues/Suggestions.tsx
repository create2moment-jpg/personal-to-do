/**
 * The local model on a dialogue (B-180): a shorter wording of the owner's words, questions back about what a line
 * changed, and what of the period has no chosen line. Nothing is sent before the owner allows it for this dialogue, and
 * no word of theirs changes without "Use".
 */
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Plus, Sparkles, X } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import { api } from "../../lib/api";
import type { DialogueItemOut, DialogueOut, DialogueSuggestOut } from "../../lib/api.gen";
import { errorText } from "../../lib/errors";
import { randomId } from "../../lib/noteSaver";
import { useSuggestion } from "../../lib/suggest";
import { tryUndo } from "../../lib/tryUndo";
import { AskButton, Doubt, Failed, whatGoes, Working } from "../suggest/Suggest";

export type What = "shorter" | "changed" | "missing";
type Field = DialogueSuggestOut["shorter"][number]["field"];
type Part = DialogueSuggestOut["missing"][number];

export function useDialogueSuggest(dialogue: DialogueOut, flush: () => Promise<boolean>, refresh: () => Promise<unknown>) {
  const id = dialogue.id;
  const qc = useQueryClient();
  const open = !!dialogue.content && !dialogue.sealed && dialogue.note.state !== "locked";
  const state = useQuery({ queryKey: ["suggest-dialogue", id], queryFn: () => api.suggestDialogueState(id), staleTime: 0, refetchOnMount: "always", retry: false }).data;
  const s = useSuggestion<DialogueSuggestOut>();
  const [at, setAt] = useState<{ what: What; item: string } | null>(null);
  const asker = useRef<HTMLElement | null>(null);
  const { clear } = s;
  useEffect(() => {
    if (!open) clear();
  }, [open, clear]);

  const ask = (what: What, item = "") => {
    if (s.busy) return;
    asker.current = document.activeElement as HTMLElement | null;
    setAt({ what, item });
    void s.run(async (signal) => {
      // the server reads what is stored: what was just typed goes first
      if (!(await flush())) throw new Error("What you typed is not saved yet: nothing was sent.");
      return api.suggestDialogue(id, { what, item }, signal);
    });
  };
  const back = () => asker.current?.focus();
  const state_ = () => qc.invalidateQueries({ queryKey: ["suggest-dialogue", id] });
  const allow = async () => {
    if (!at || !s.result) return;
    try {
      await api.allowSuggest(id, { allow: true, model: s.result.model });
      await state_();
      back();
      ask(at.what, at.item);
    } catch (e) {
      toast.error(errorText(e));
      s.clear();
      await state_();
    }
  };
  const takeBack = async () => {
    s.clear();
    try {
      await api.allowSuggest(id, { allow: false });
      await state_();
      toast("This dialogue is not given to the model any more");
    } catch (e) {
      toast.error(errorText(e));
    }
  };

  /** Puts the shorter wording where the words it was made from still stand. */
  const use = async (item: string, p: DialogueSuggestOut["shorter"][number]) => {
    if (!(await flush())) return void toast.error("Not replaced: what you typed is not saved yet");
    try {
      const now = (await api.dialogueField(id, p.field, item)).text;
      if (now.trim() !== p.was) return void toast.error("Not replaced: these words were changed since");
      const put = (text: string, over: string) => api.keepDialogueField(id, { name: p.field, item, text, base: { text: over } }).then(refresh);
      await put(p.text, now);
      s.change((r) => ({ ...r, shorter: r.shorter.filter((x) => x.field !== p.field) }));
      toast("Replaced with the shorter wording", { duration: 10_000, action: { label: "Undo", onClick: () => tryUndo(() => put(now, p.text)) } });
      back();
    } catch (e) {
      toast.error(errorText(e));
    }
  };
  const taking = useRef(false);
  const usePart = async (part: Part) => {
    if (taking.current) return;
    taking.current = true;
    const line = randomId();
    try {
      // a project is no line by itself: its name starts one of the owner's own
      await api.addDialogueItem(id, part.kind === "project" ? { id: line, kind: "own", text: part.name } : { id: line, kind: part.kind, ref: part.ref });
      s.change((r) => ({ ...r, missing: r.missing.filter((x) => x !== part) }));
      await refresh();
      toast("Added to What I bring", { duration: 10_000, action: { label: "Undo", onClick: () => tryUndo(() => api.removeDialogueItem(id, line).then(refresh)) } });
    } catch (e) {
      toast.error(errorText(e));
    } finally {
      taking.current = false;
    }
  };

  return {
    shown: open && !!state?.ready,
    model: state?.model ?? "",
    allowed: !!state?.allowed,
    s,
    at,
    ask,
    allow,
    back,
    takeBack,
    use,
    usePart,
    /** The result, when it is of this kind and line. */
    of: (what: What, item = "") => (at?.what === what && at.item === item ? s.result : null),
  };
}
export type DialogueSuggest = ReturnType<typeof useDialogueSuggest>;

/** The button that asks for ``what``; while the model works on it, the one that stops it. */
export function Asking({ suggest, what, item = "", label, disabled }: { suggest: DialogueSuggest; what: What; item?: string; label?: string; disabled?: boolean }) {
  const mine = suggest.at?.what === what && suggest.at.item === item;
  const busy = suggest.s.busy && mine;
  return <AskButton label={label} busy={busy} disabled={disabled || (suggest.s.busy && !mine)} onAsk={() => suggest.ask(what, item)} onStop={suggest.s.clear} />;
}

/** Under the button that asked: that it works, what went wrong, or the question before anything is sent. */
export function Answering({ suggest, what, item = "" }: { suggest: DialogueSuggest; what: What; item?: string }) {
  const mine = suggest.at?.what === what && suggest.at.item === item;
  const r = suggest.of(what, item);
  const allow = useRef<HTMLButtonElement | null>(null);
  const asks = !!r?.ask;
  useEffect(() => {
    if (asks) allow.current?.focus();
  }, [asks]);
  if (!mine) return null;
  return (
    <>
      {suggest.s.busy && <Working model={suggest.model} />}
      {suggest.s.error && <Failed>{suggest.s.error}</Failed>}
      {r && asks && (
        <div className="sug-consent" role="group" aria-label="Before anything is sent">
          <p>{whatGoes(r.ask, r.model)}</p>
          <div>
            <button type="button" ref={allow} className="btn sm primary" onClick={() => void suggest.allow()}>
              Allow for this dialogue
            </button>
            <button type="button" className="btn sm ghost" onClick={suggest.s.clear}>
              Not now
            </button>
          </div>
        </div>
      )}
      {r?.note && !asks && <p className="faint sug-note">{r.note}</p>}
    </>
  );
}

export function ShorterFor({ suggest, item, field }: { suggest: DialogueSuggest; item: DialogueItemOut; field: Field }) {
  const p = suggest.of("shorter", item.id)?.shorter.find((x) => x.field === field);
  if (!p || item[field].trim() !== p.was) return null; // the words changed since: nothing to replace
  return (
    <div className="sug-result sug-shorter" role="region" aria-label="Shorter wording">
      <p className="sug-new">{p.text}</p>
      <Doubt flag={p.flag} />
      <div className="sug-actions">
        <button type="button" className="btn sm" onClick={() => void suggest.use(item.id, p)}>
          Use
        </button>
        <button type="button" className="btn icon sm ghost" aria-label="Dismiss the shorter wording" title="Dismiss" onClick={() => suggest.s.change((r) => ({ ...r, shorter: r.shorter.filter((x) => x !== p) }))}>
          <X />
        </button>
      </div>
    </div>
  );
}

export function QuestionsFor({ suggest, item }: { suggest: DialogueSuggest; item: string }) {
  const r = suggest.of("changed", item);
  if (!r?.questions.length) return null;
  return (
    <div className="sug-result" role="region" aria-label="Questions back">
      <p className="faint sug-from">To help you say what it changed. Answer in your own words.</p>
      <ul className="sug-list">
        {r.questions.map((q) => (
          <li key={q.text} className="sug-row sug-item">
            <span className="sug-question">
              {q.text}
              <Doubt flag={q.flag} />
            </span>
            <button type="button" className="btn icon sm ghost" aria-label={`Dismiss: ${q.text}`} title="Dismiss" onClick={() => suggest.s.change((now) => ({ ...now, questions: now.questions.filter((x) => x !== q) }))}>
              <X />
            </button>
          </li>
        ))}
      </ul>
    </div>
  );
}

export function Missing({ suggest }: { suggest: DialogueSuggest }) {
  const r = suggest.of("missing");
  if (!r || r.ask || (!r.missing.length && !r.spoken.length)) return null;
  const kind = { project: "project", goal: "goal", note: "feedback", document: "feedback" };
  return (
    <div className="sug-result" role="region" aria-label="Without a chosen line">
      <div className="sug-head">
        <h4>Without a chosen line</h4>
        <button
          type="button"
          className="btn icon sm ghost"
          aria-label="Close the list"
          title="Close"
          onClick={() => {
            suggest.s.clear();
            suggest.back();
          }}
        >
          <X />
        </button>
      </div>
      <p className="faint sug-from">{r.model ? "Read from your records." : "Read from your records; nothing was sent to a model."}</p>
      <ul className="sug-list sug-parts">
        {r.missing.map((p) => (
          <li key={`${p.kind}:${p.ref}`} className="sug-row sug-item">
            <span className="sug-part">
              {p.name}
              <span className="faint sug-of"> · {kind[p.kind]}</span>
            </span>
            <button type="button" className="btn sm ghost" aria-label={`Use: ${p.name}`} title="Add to What I bring" onClick={() => void suggest.usePart(p)}>
              <Plus /> Use
            </button>
            <button type="button" className="btn icon sm ghost" aria-label={`Dismiss: ${p.name}`} title="Dismiss" onClick={() => suggest.s.change((now) => ({ ...now, missing: now.missing.filter((x) => x !== p) }))}>
              <X />
            </button>
          </li>
        ))}
      </ul>
      {r.spoken.length > 0 && (
        <p className="faint sug-note">
          Not listed, because {r.model || "the local model"} reads your own words as speaking of {r.spoken.length === 1 ? "it" : "them"}: {r.spoken.join(", ")}.
        </p>
      )}
    </div>
  );
}

/** Said while this dialogue may be read, with the way to take it back. */
export function Allowed({ suggest }: { suggest: DialogueSuggest }) {
  if (!suggest.shown || !suggest.allowed) return null;
  return (
    <p className="faint sug-allowed">
      <Sparkles aria-hidden /> {suggest.model || "The local model"} may read lines of this dialogue when you ask.{" "}
      <button type="button" className="link-btn" onClick={() => void suggest.takeBack()}>
        Take back
      </button>
    </p>
  );
}
