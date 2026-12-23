import { useQuery } from "@tanstack/react-query";
import { Command } from "cmdk";
import { Lock, Search } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import { api } from "../../lib/api";
import { errorText } from "../../lib/errors";
import { requestUnlock } from "../../lib/lock";
import { contentApi, type NoteOutline, rankNotes } from "../../lib/noteContent";
import { Dialog } from "../primitives";

/** "Add to an existing note": which one. The text goes at its end. */
export function AddToNoteDialog({ open, onPick, onClose }: { open: boolean; onPick: (to: NoteOutline) => void; onClose: () => void }) {
  return (
    <Dialog open={open} onClose={onClose} label="Add to a note" width={560}>
      {open && <Body onPick={onPick} onClose={onClose} />}
    </Dialog>
  );
}

function Body({ onPick, onClose }: { onPick: (to: NoteOutline) => void; onClose: () => void }) {
  const [q, setQ] = useState("");
  const [sure, setSure] = useState<NoteOutline | null>(null);
  const { data: titles } = useQuery({ queryKey: ["note-titles"], queryFn: api.noteTitles });
  const busy = useRef(false);
  const yes = useRef<HTMLButtonElement>(null);
  useEffect(() => yes.current?.focus(), [sure]);
  const finish = (n: NoteOutline) => (onPick(n), onClose());

  const choose = async (id: string) => {
    if (busy.current) return;
    busy.current = true;
    try {
      let n = await contentApi.outline(id);
      if (n.sealed) {
        if (!(await requestUnlock(`Unlock to put text into “${n.title}”.`))) return;
        n = await contentApi.outline(id);
        if (n.sealed) return;
      }
      if (n.locked) setSure(n);
      else finish(n);
    } catch (e) {
      toast.error(errorText(e));
    } finally {
      busy.current = false;
    }
  };

  if (sure)
    return (
      <div className="move-sure" role="alertdialog" aria-label="A locked note" aria-describedby="add-sure-text">
        <p id="add-sure-text">
          <Lock size={16} aria-hidden="true" /> <strong>“{sure.title}” is locked, the Scratchpad is not.</strong> The text stays in the pad, where it is stored unencrypted.
        </p>
        <div className="move-sure-actions">
          <button type="button" className="btn" onClick={() => setSure(null)}>
            Choose another note
          </button>
          <button type="button" ref={yes} className="btn primary" onClick={() => finish(sure)}>
            Add it
          </button>
        </div>
      </div>
    );

  const rows = titles ? rankNotes(titles, q, "") : [];
  return (
    <Command label="Add to a note" loop shouldFilter={false}>
      <div style={{ position: "relative" }}>
        <Search className="cmdk-search-icon" />
        <Command.Input value={q} onValueChange={setQ} placeholder="Add to which note?" autoFocus />
      </div>
      <Command.List>
        {titles && <Command.Empty>No note found.</Command.Empty>}
        {rows.map((t) => (
          <Command.Item key={t.id} value={t.id} onSelect={() => void choose(t.id)}>
            {t.title}
          </Command.Item>
        ))}
      </Command.List>
    </Command>
  );
}
