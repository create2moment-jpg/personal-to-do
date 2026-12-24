/** Pick a page of the Prompt Book, then see what goes along and answer its blanks. */
import { useQuery } from "@tanstack/react-query";
import { Command } from "cmdk";
import { BookOpenText, Search, Sparkles, Star } from "lucide-react";
import { useState } from "react";
import { api } from "../../lib/api";
import { recentPrompts } from "../../lib/promptRuns";
import { useUi } from "../../lib/ui-store";
import { BlankForm } from "../blanks/BlankForm";

/** The server sends no more of a note than this (application/prompt_run.py). */
export const MOST_SENT = 12_000;

export interface Picked {
  id: string;
  title: string;
  values: Record<string, string>;
}

const allWords = (value: string, search: string) => {
  const hay = value.toLowerCase();
  return search.toLowerCase().split(/\s+/).every((w) => hay.includes(w)) ? 1 : 0;
};

export function PromptPicker({ noteId, what, length, onRun, close }: { noteId: string; what: "selection" | "note"; length: number; onRun: (p: Picked) => void; close: () => void }) {
  const ui = useUi();
  const [chosen, setChosen] = useState<{ id: string; title: string } | null>(null);
  const { data, isError } = useQuery({ queryKey: ["note-prompts"], queryFn: api.notePrompts, gcTime: 0, staleTime: Infinity });
  const page = useQuery({ queryKey: ["note-prompt-page", chosen?.id], queryFn: () => api.node(chosen!.id), enabled: !!chosen, gcTime: 0 });

  if (data?.why)
    return (
      <div className="prompt-pick-note">
        <h3>Run a prompt on this note</h3>
        <p>{data.why}</p>
        <div className="lc-foot">
          <button className="btn primary" autoFocus onClick={() => (close(), ui.navigate("settings", "ai"))}>
            Open AI settings
          </button>
        </div>
      </div>
    );

  if (chosen) {
    if (!page.data) return <div className="faint prompt-pick-note">{page.isError ? "That prompt could not be read." : "Reading…"}</div>;
    const goes = `${what === "selection" ? "the selected text" : "the whole note"} (${length.toLocaleString()} characters${length > MOST_SENT ? `; only the first ${MOST_SENT.toLocaleString()} are sent` : ""})`;
    return (
      <BlankForm
        key={chosen.id}
        text={page.data.body}
        title={chosen.title}
        notes={[noteId]}
        act={{ label: "Run", icon: <Sparkles />, cancel: close, hint: `Goes to the model on this computer: the prompt and ${goes}.` }}
        onCopy={(_, values) => onRun({ ...chosen, values })}
      />
    );
  }

  const recent = recentPrompts();
  const pages = data?.pages ?? [];
  const last = recent.flatMap((id) => pages.filter((p) => p.id === id));
  const row = (p: (typeof pages)[number]) => (
    <Command.Item key={p.id} value={`${p.title}\n${p.book}\n${p.id}`} onSelect={() => setChosen({ id: p.id, title: p.title })}>
      <BookOpenText />
      <span>{p.title}</span>
      {p.rated && <Star size={12} aria-label="Rated" />}
      <span className="cmd-hint">{p.book}</span>
    </Command.Item>
  );
  return (
    <Command label="Run a prompt on this note" filter={allWords} loop>
      <div style={{ position: "relative" }}>
        <Search className="cmdk-search-icon" />
        <Command.Input placeholder="Which prompt?" autoFocus />
      </div>
      <Command.List>
        {data && <Command.Empty>{pages.length ? "No prompt matches." : "The Prompt Book has no page with text yet."}</Command.Empty>}
        {!data && <div className="faint blank-note">{isError ? "The list could not be read." : "Reading…"}</div>}
        {last.length > 0 && <Command.Group heading="Last run">{last.map(row)}</Command.Group>}
        {pages.length > last.length && <Command.Group heading="Prompt Book">{pages.filter((p) => !recent.includes(p.id)).map(row)}</Command.Group>}
      </Command.List>
    </Command>
  );
}
