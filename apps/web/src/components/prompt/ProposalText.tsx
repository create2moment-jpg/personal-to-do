/**
 * What the model wrote, shown as the note would show it. Read only: nothing in it loads, runs or opens.
 * A picture is written out with its address, and a link is not followed from here.
 */
import Link from "@tiptap/extension-link";
import Table from "@tiptap/extension-table";
import TableCell from "@tiptap/extension-table-cell";
import TableHeader from "@tiptap/extension-table-header";
import TableRow from "@tiptap/extension-table-row";
import TaskItem from "@tiptap/extension-task-item";
import TaskList from "@tiptap/extension-task-list";
import { EditorContent, useEditor } from "@tiptap/react";
import StarterKit from "@tiptap/starter-kit";
import { type MouseEvent, useEffect } from "react";
import { Markdown } from "tiptap-markdown";

const PICTURE = /!\[([^\]\n]*)\]\(([^)\n]*)\)|<img\b[^>]*>/gi;
/** Pictures as words: the preview never asks for one, and says what would be inserted. */
export const picturesAsText = (md: string) => md.replace(PICTURE, (_: string, alt?: string, src?: string) => (src === undefined ? "`(a picture)`" : `(picture: ${alt || "no caption"}, \`${src}\`)`));

const noFollow = (e: MouseEvent) => {
  if ((e.target as HTMLElement).closest("a")) e.preventDefault();
};

export function ProposalText({ markdown }: { markdown: string }) {
  const shown = picturesAsText(markdown);
  const editor = useEditor({
    editable: false,
    extensions: [StarterKit, TaskList, TaskItem.configure({ nested: true }), Table, TableRow, TableHeader, TableCell, Link.configure({ openOnClick: false, autolink: false }), Markdown.configure({ html: true, breaks: true })],
    content: shown,
  });
  useEffect(() => void (editor && !editor.isDestroyed && editor.commands.setContent(shown, false)), [editor, shown]);
  return (
    <div className="prompt-answer-text" onClickCapture={noFollow} onAuxClickCapture={noFollow}>
      <EditorContent editor={editor} />
    </div>
  );
}
