import { useQuery } from "@tanstack/react-query";
import { Command } from "cmdk";
import { ArrowDownToLine, ChevronLeft, FilePlus2, Hash, Lock, NotebookPen, Search } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import { api } from "../../lib/api";
import { errorText } from "../../lib/errors";
import { requestUnlock } from "../../lib/lock";
import { onLockSignal } from "../../lib/lockSignal";
import { contentApi, freeTitle, leavesLink, type NoteOutline, rankNotes, rememberLink, type TextTarget } from "../../lib/noteContent";
import { Dialog } from "../primitives";
import { aboutPiece, type TextAsk } from "./moveText";

interface Props {
  ask: TextAsk | null;
  note: { id: string; title: string; locked?: boolean };
  onPick: (ask: TextAsk, to: TextTarget) => void;
  onClose: () => void;
}

/** "Move to note…" and "Copy to note…": which note, then where in it. */
export function MoveTextDialog({ ask, note, onPick, onClose }: Props) {
  const label = ask?.op === "copy" ? "Copy to note" : "Move to note";
  return (
    <Dialog open={!!ask} onClose={onClose} label={label} width={560}>
      {ask && <Body label={label} ask={ask} note={note} onPick={onPick} onClose={onClose} />}
    </Dialog>
  );
}

function Body({ label, ask, note, onPick, onClose }: Props & { ask: TextAsk; label: string }) {
  // asked now: a note made a moment ago must be in the list
  const { data: titles, isError } = useQuery({ queryKey: ["note-titles"], queryFn: api.noteTitles, staleTime: 0 });
  const [q, setQ] = useState("");
  const [link, setLink] = useState(leavesLink);
  const [chosen, setChosen] = useState<NoteOutline | null>(null);
  const [sure, setSure] = useState<{ under: number | null } | null>(null);
  const busy = useRef(false);
  const yes = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (sure) yes.current?.focus();
  }, [sure]);
  // the headings of a locked note leave the screen with the lock, also those that were asked for before it closed
  const signals = useRef(0);
  const shown = useRef("");
  shown.current = chosen?.id ?? "";
  useEffect(
    () =>
      onLockSignal((s) => {
        signals.current++;
        if (s.type === "item-locked" && (s.kind !== "note" || s.id !== shown.current)) return;
        setChosen(null);
        setSure(null);
      }),
    [],
  );
  const move = ask.op === "move";
  const name = q.trim().replace(/\s+/g, " ");
  const about = aboutPiece(ask.doc, ask.unit);

  const finish = (to: TextTarget) => {
    onClose();
    onPick(ask, to);
  };
  const into = (n: NoteOutline, under: number | null, allowLocked = false) => {
    // the text of a locked note goes into an open one only with an explicit yes
    if (note.locked && !n.locked && !allowLocked) return setSure({ under });
    finish({ kind: "note", note: n, under, link: move && link, allowLocked });
  };
  const choose = async (id: string) => {
    if (busy.current) return;
    busy.current = true;
    try {
      let asked = signals.current;
      let n = await contentApi.outline(id);
      if (n.sealed) {
        if (!(await requestUnlock(`Unlock to put text into “${n.title}”.`))) return;
        asked = signals.current;
        n = await contentApi.outline(id);
        if (n.sealed) return;
      }
      if (asked !== signals.current) return; // something was locked meanwhile: choose again
      setQ("");
      setChosen(n);
      if (!n.headings.length) into(n, null);
    } catch (e) {
      toast.error(errorText(e));
    } finally {
      busy.current = false;
    }
  };

  if (chosen && sure)
    return (
      <div className="move-sure" role="alertdialog" aria-label="Text of a locked note" aria-describedby="move-sure-text">
        <p id="move-sure-text">
          <Lock size={16} aria-hidden="true" /> <strong>This note is locked, “{chosen.title}” is not.</strong> The text will be stored there unencrypted: search, the AI and exports can read it.
        </p>
        <div className="move-sure-actions">
          <button type="button" className="btn" onClick={() => (setSure(null), setChosen(null))}>
            Choose another note
          </button>
          <button type="button" ref={yes} className="btn primary" onClick={() => into(chosen, sure.under, true)}>
            {move ? "Move it unencrypted" : "Copy it unencrypted"}
          </button>
        </div>
      </div>
    );

  const rows = titles ? rankNotes(titles, name, note.id) : [];
  // a title is never encrypted, so the words of a locked note do not become one by themselves
  const newTitle = titles && freeTitle(name || (note.locked ? `${note.title} (part)` : about.heading || about.words || `${note.title} (part)`), titles);
  const parts = (chosen?.headings ?? []).map((h, i) => ({ ...h, i })).filter((h) => name.toLowerCase().split(" ").every((w) => h.text.toLowerCase().includes(w)));
  const tick = move && (
    <label className="move-link">
      <input type="checkbox" checked={link} onChange={(e) => (setLink(e.target.checked), rememberLink(e.target.checked))} /> Leave a link to the new place where the text was
    </label>
  );
  return (
    <Command
      key={chosen ? "where" : "which"}
      label={label}
      loop
      shouldFilter={false}
      onKeyDown={(e) => {
        if (e.key === "Backspace" && chosen && !q) (e.preventDefault(), setChosen(null));
      }}
    >
      {chosen && (
        <div className="move-into">
          <button type="button" className="btn sm ghost" onClick={() => (setQ(""), setChosen(null))}>
            <ChevronLeft /> Other note
          </button>
          <strong>{chosen.title}</strong>
        </div>
      )}
      <div style={{ position: "relative" }}>
        <Search className="cmdk-search-icon" />
        <Command.Input value={q} onValueChange={setQ} placeholder={chosen ? "Where in it? Find a heading…" : `${label}…`} autoFocus />
      </div>
      {tick}
      {chosen ? (
        <Command.List>
          {!name && (
            <Command.Item value="end" onSelect={() => into(chosen, null)}>
              <ArrowDownToLine />
              <span>At the end of the note</span>
            </Command.Item>
          )}
          <Command.Empty>No heading with “{name}”.</Command.Empty>
          {parts.length > 0 && (
            <Command.Group heading="Under a heading">
              {parts.map((h) => (
                <Command.Item key={h.i} value={`h${h.i}`} onSelect={() => into(chosen, h.i)} style={name ? undefined : { paddingLeft: `${0.7143 + (h.level - 1) * 0.9}rem` }}>
                  <Hash />
                  <span>{h.text}</span>
                </Command.Item>
              ))}
            </Command.Group>
          )}
        </Command.List>
      ) : (
        <Command.List>
          <Command.Empty>{isError ? "Can’t load your notes. Try again in a moment." : "Loading…"}</Command.Empty>
          {rows.length > 0 && (
            <Command.Group heading={name ? "Notes" : "Recent notes"}>
              {rows.map((t) => (
                <Command.Item key={t.id} value={t.id} onSelect={() => void choose(t.id)}>
                  <NotebookPen />
                  <span>{t.title}</span>
                </Command.Item>
              ))}
            </Command.Group>
          )}
          {newTitle && (
            <Command.Group heading="New">
              <Command.Item value="new" onSelect={() => finish({ kind: "new", title: newTitle, link: move && link })}>
                <FilePlus2 />
                <span>
                  New {note.locked ? "locked " : ""}note {name ? "" : "from this: "}“{newTitle}”
                </span>
              </Command.Item>
            </Command.Group>
          )}
        </Command.List>
      )}
    </Command>
  );
}
