/** The dialog for "Fill in" and for Ctrl+K "Commands": pick a command, fill its blanks, copy. */
import { useQuery } from "@tanstack/react-query";
import { Command } from "cmdk";
import { BookOpenText, FileText, Search, Star } from "lucide-react";
import { useEffect, useState } from "react";
import { toast } from "sonner";
import { api } from "../../lib/api";
import { COMMANDS_EVENT, FILL_EVENT, type FillRequest } from "../../lib/blankEvents";
import { Dialog, Kbd } from "../primitives";
import { BlankForm, copyText } from "./BlankForm";

interface Picked extends FillRequest {
  title: string;
  pageId?: string;
}

const allWords = (value: string, search: string) => {
  const hay = value.toLowerCase();
  return search.toLowerCase().split(/\s+/).every((w) => hay.includes(w)) ? 1 : 0;
};

export function BlanksHost() {
  const [state, setState] = useState<"closed" | "list" | Picked>("closed");

  useEffect(() => {
    const fill = (e: Event) => setState({ ...(e as CustomEvent<FillRequest>).detail, title: "Fill in" });
    const list = () => setState("list");
    window.addEventListener(FILL_EVENT, fill);
    window.addEventListener(COMMANDS_EVENT, list);
    return () => {
      window.removeEventListener(FILL_EVENT, fill);
      window.removeEventListener(COMMANDS_EVENT, list);
    };
  }, []);

  const copy = (picked: Picked, filled: string, values: Record<string, string>) => {
    setState("closed");
    void copyText(
      filled,
      () => toast.success("Copied", { description: `${filled.length} characters` }),
      () => toast("Copy blocked by the browser", { description: "Select the text and copy it manually." }),
    );
    // counts the use of a prompt, as copying on its page does; hidden values are not sent
    if (picked.pageId) void api.usePage(picked.pageId, values).catch(() => undefined);
  };

  return (
    <Dialog open={state !== "closed"} onClose={() => setState("closed")} label={state === "list" ? "Commands" : "Fill in"} width={640}>
      {state === "list" && <List onPick={setState} />}
      {typeof state === "object" && <BlankForm key={state.text} text={state.text} title={state.title} locked={state.locked} onCopy={(f, v) => copy(state, f, v)} />}
    </Dialog>
  );
}

function List({ onPick }: { onPick: (p: Picked) => void }) {
  // read once per opening; typing filters what is here
  const { data, isError } = useQuery({ queryKey: ["snippets"], queryFn: api.snippets, gcTime: 0, staleTime: Infinity });
  return (
    <Command label="Commands" filter={allWords} loop>
      <div style={{ position: "relative" }}>
        <Search className="cmdk-search-icon" />
        <Command.Input placeholder="Find a command or prompt…" autoFocus />
      </div>
      <Command.List>
        {data && (
          <Command.Empty>
            {data.length ? "No match." : "Nothing yet. Write {{name}} in a code block of a note or in a Prompt Book page, or star a note that holds commands."}
          </Command.Empty>
        )}
        {!data && <div className="faint blank-note">{isError ? "The list could not be read." : "Reading…"}</div>}
        {data?.map((s) => (
          <Command.Item key={`${s.source}-${s.id}-${s.index}`} value={`${s.title}\n${s.text}\n${s.source}-${s.id}-${s.index}`} onSelect={() => onPick({ text: s.text, title: s.title, locked: false, ...(s.source === "page" ? { pageId: s.id } : {}) })}>
            {s.source === "page" ? <BookOpenText /> : <FileText />}
            <span>{s.title}</span>
            {s.starred && <Star size={12} aria-label="Starred" />}
            <span className="cmd-snippet">{s.text.slice(0, 200)}</span>
          </Command.Item>
        ))}
      </Command.List>
      <div className="cmdk-footer">
        <span>
          <Kbd>↵</Kbd> fill in
        </span>
        <span>
          <Kbd>↵</Kbd> again to copy
        </span>
        <span>
          <Kbd>esc</Kbd> close
        </span>
      </div>
    </Command>
  );
}
