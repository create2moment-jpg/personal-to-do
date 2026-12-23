import type { Editor } from "@tiptap/core";
import { tryUndo } from "../../lib/tryUndo";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import { api } from "../../lib/api";
import { invalidateTasks } from "../../lib/queries";
import type { TaskRef, TaskStatus } from "../../lib/types";
import { useUi } from "../../lib/ui-store";
import { makeTask } from "./makeTask";
import { findTies, redrawTies, taskTieStorage } from "./taskTie";

const idsOf = (editor: Editor) => [...new Set(findTies(editor.state.doc).map((t) => t.id))].sort().join(",");

/** Feeds the tied lines of an open note with how their tasks are, and does what is asked on them. */
export function useTaskTies(editor: Editor | null, note: { title: string; locked?: boolean; updated_at?: string }) {
  const ui = useUi();
  const qc = useQueryClient();
  const [ids, setIds] = useState("");
  useEffect(() => {
    if (!editor) return;
    const read = () => setIds(idsOf(editor));
    const onTr = ({ transaction }: { transaction: { docChanged: boolean } }) => transaction.docChanged && read();
    read();
    editor.on("transaction", onTr);
    return () => void editor.off("transaction", onTr);
  }, [editor]);
  // changes made in this window arrive at once (invalidateTasks); those of other windows with the next look
  const { data } = useQuery({
    queryKey: ["task-refs", ids],
    queryFn: async () => ({ asked: ids.split(","), refs: await api.taskRefs(ids.split(",")) }),
    enabled: ids !== "" && !note.locked, // not even the ids of a locked text leave the editor
    refetchInterval: 10_000,
    refetchOnWindowFocus: true,
    placeholderData: (old) => old,
  });

  const noteRef = useRef(note);
  noteRef.current = note;
  useEffect(() => {
    const st = editor && taskTieStorage(editor);
    if (!editor || !st) return;
    /** False: it failed, and was said. */
    const move = (ref: TaskRef, status: TaskStatus) =>
      api.moveTask(ref.task_id, { status }).then(
        () => (invalidateTasks(qc), true),
        (e: Error) => (toast.error(e.message), false),
      );
    st.open = ui.openTask;
    st.toggle = (ref, done) => {
      const before = ref.status;
      void move(ref, done ? "done" : ref.scheduled_date ? "planned" : "backlog").then((ok) => {
        if (ok && done) toast.success("Completed", { description: ref.title, action: { label: "Undo", onClick: () => tryUndo(() => api.moveTask(ref.task_id, { status: before }).then(() => invalidateTasks(qc))) } });
      });
    };
    st.make = (keep) => void makeTask(editor, { note: noteRef.current, at: editor.state.selection.from, keep, open: ui.openTask });
    return () => void (st.open = st.toggle = st.make = null);
  }, [editor, ui, qc]);

  useEffect(() => {
    const st = editor && taskTieStorage(editor);
    if (!editor || !st) return;
    st.off = !!note.locked;
    if (st.off) {
      st.refs.clear();
      st.asked.clear();
      st.released.clear();
      qc.removeQueries({ queryKey: ["task-refs", ids] });
      redrawTies(editor);
    }
  }, [editor, qc, ids, note.locked]);

  useEffect(() => {
    const st = editor && taskTieStorage(editor);
    if (!editor || !st || note.locked) return;
    st.off = false;
    st.saved = note.updated_at;
    for (const r of data?.refs ?? []) {
      st.refs.set(r.id, r);
      if (!r.deleted_at) st.released.delete(r.id); // restored: tied again
    }
    for (const id of data?.asked ?? []) {
      st.asked.add(id);
      if (!data!.refs.some((r) => r.id === id)) st.refs.delete(id);
    }
    // never in the middle of a composed character: the next keys draw it anyway
    if (!(editor.view as unknown as { composing?: boolean }).composing) redrawTies(editor);
  }, [editor, data, note.updated_at, note.locked]);
}
