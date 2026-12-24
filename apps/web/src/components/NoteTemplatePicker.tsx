import type { Editor } from "@tiptap/core";
import { closeHistory } from "@tiptap/pm/history";
import { Command } from "cmdk";
import { CornerDownLeft, Search } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import { api } from "../lib/api";
import { errorText } from "../lib/errors";
import { parseBlanks } from "../lib/blanks";
import { fillOutsideCode, fillTemplate, outsideCode } from "../lib/fillTemplate";
import { requestUnlock } from "../lib/lock";
import { editorText, splitFrontMatter } from "../lib/noteMarkdown";
import { guardMarkdown } from "../lib/noteGuard";
import { useNotes, useSettings } from "../lib/queries";
import type { Note } from "../lib/types";
import { BlankForm } from "./blanks/BlankForm";
import { TEMPLATE_EVENT } from "./noteBlocks";
import { Dialog } from "./primitives";

/** "Template" in the `/` menu: pick one, and its text goes in at the cursor. */
export function NoteTemplatePicker({ editor, note, title }: { editor: Editor | null; note: Pick<Note, "id" | "locked">; title: string }) {
  const [open, setOpen] = useState(false);
  useEffect(() => {
    if (!editor) return;
    const dom = editor.view.dom;
    const show = () => setOpen(true);
    dom.addEventListener(TEMPLATE_EVENT, show);
    return () => dom.removeEventListener(TEMPLATE_EVENT, show);
  }, [editor]);
  const close = () => {
    setOpen(false);
    setTimeout(() => !editor?.isDestroyed && editor?.commands.focus(), 0);
  };
  return (
    <Dialog open={open} onClose={close} label="Insert a template" width={480}>
      {open && editor && <List editor={editor} note={note} title={title} close={close} />}
    </Dialog>
  );
}

function List({ editor, note, title, close }: { editor: Editor; note: Pick<Note, "id" | "locked">; title: string; close: () => void }) {
  const { data: all, isLoading } = useNotes("template");
  const templates = (all ?? []).filter((t) => t.id !== note.id);
  const busy = useRef(false);
  const [asking, setAsking] = useState<{ id: string; title: string; text: string; locked: boolean } | null>(null);
  const zone = useSettings().data?.timezone;

  /** At the cursor, a selection is left as it is; a step of its own in Undo. */
  const put = (text: string) => {
    if (editor.isDestroyed || !editor.isEditable) {
      toast("This note can’t be changed right now");
      return false;
    }
    editor
      .chain()
      .command(({ tr }) => (closeHistory(tr), true))
      .insertContentAt(editor.state.selection.to, guardMarkdown(text))
      .scrollIntoView()
      .run();
    close();
  };

  const insert = async (id: string) => {
    if (busy.current) return;
    busy.current = true;
    try {
      let tpl = await api.note(id);
      if (tpl.sealed) {
        if (!(await requestUnlock("Unlock to use this template."))) return;
        tpl = await api.note(id);
      }
      if (tpl.sealed) return void toast.error("That template is locked. Unlock it first.");
      // text from a locked note goes into an open one only with an explicit yes
      if (tpl.locked && !note.locked && !window.confirm(`“${tpl.title}” is locked and this note is not. Its text would be stored here unencrypted. Insert it?`)) return;
      const text = fillTemplate(splitFrontMatter(editorText(tpl.body)).text.trim(), title.trim() || "Untitled", new Date(), zone);
      if (!text) return void toast("That template is empty");
      if (editor.isDestroyed || !editor.isEditable) return void toast("This note can’t be changed right now");
      // a template with blanks of its own asks for them first
      if (parseBlanks(outsideCode(text)).length) return setAsking({ id, title: tpl.title, text, locked: !!(tpl.locked || note.locked) });
      put(text);
    } catch (e) {
      toast.error(errorText(e));
    } finally {
      busy.current = false;
    }
  };

  if (asking)
    return (
      <BlankForm
        text={outsideCode(asking.text)}
        title={asking.title}
        locked={asking.locked}
        notes={[note.id, asking.id]}
        act={{ label: "Insert", icon: <CornerDownLeft />, hint: "A blank left empty stays as written.", cancel: close, shown: (values) => fillOutsideCode(asking.text, values) }}
        onCopy={(_, values) => put(fillOutsideCode(asking.text, values))}
      />
    );
  return (
    <Command label="Insert a template">
      <div style={{ position: "relative" }}>
        <Search className="cmdk-search-icon" />
        <Command.Input autoFocus placeholder="Which template?" />
      </div>
      <Command.List>
        {!isLoading && (
          <Command.Empty>
            {templates.length ? "No template matches." : "No templates yet. Set a note’s kind to Template; {{date}} and {{title}} inside are filled in."}
          </Command.Empty>
        )}
        {templates.map((t) => (
          <Command.Item key={t.id} value={`${t.title} ${t.id}`} onSelect={() => void insert(t.id)}>
            {t.title}
          </Command.Item>
        ))}
      </Command.List>
    </Command>
  );
}
