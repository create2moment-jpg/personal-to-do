import { withoutFormats } from "./noteFormats";
import type { DragEndEvent } from "@dnd-kit/core";
import type { DragEvent } from "react";
import { toast } from "sonner";
import { api } from "./api";
import { invalidateTasks, invalidateTime, queryClient } from "./queries";
import { announceMove } from "./bulk";
import { undoEach } from "./tryUndo";
import { addDays, isoDay, relativeDay } from "./util";

/*
 * Cross-view drag and drop. Anything tagged with data-drop-target accepts
 * tasks (and, for "book", notes). Lists use native HTML5 drag; the dnd-kit
 * boards (Today, Week) fall back to these targets when dropped outside.
 */

export const TASK_MIME = "application/x-ppos-task";
export const NOTE_MIME = "application/x-ppos-note";
export const NOTES_MIME = "application/x-ppos-notes";
export const FOLDER_MIME = "application/x-ppos-note-folder";

export type DropTarget = "today" | "tomorrow" | "backlog" | "sprint" | "book" | `day:${string}` | `project:${string}` | `goal:${string}`;

export function startTaskDrag(e: DragEvent, taskId: string, title: string) {
  e.dataTransfer.setData(TASK_MIME, taskId);
  e.dataTransfer.setData("text/plain", title);
  e.dataTransfer.effectAllowed = "move";
}

/** Drag a note, or every selected one (`ids`): homes in Notes take them all, the Prompt Book takes the one that was grabbed. */
export function startNoteDrag(e: DragEvent, noteId: string, title: string, ids: string[] = [noteId]) {
  e.dataTransfer.setData(NOTE_MIME, noteId);
  e.dataTransfer.setData(NOTES_MIME, JSON.stringify(ids));
  e.dataTransfer.setData("text/plain", title);
  e.dataTransfer.effectAllowed = "copyMove";
}

/** The notes being dropped, or none when something else was dragged. */
export function droppedNotes(e: DragEvent): string[] {
  try {
    const ids: unknown = JSON.parse(e.dataTransfer.getData(NOTES_MIME) || "[]");
    return Array.isArray(ids) ? ids.filter((x): x is string => typeof x === "string") : [];
  } catch {
    return [];
  }
}

/** Says where the task went and offers the way back. */
async function moveToProject(taskId: string, projectId: string): Promise<void> {
  const [before, projects] = await Promise.all([api.task(taskId), api.allProjects()]);
  if (before.project_id === projectId) return; // it is there already
  await api.updateTask(taskId, { project_id: projectId });
  const name = projects.find((p) => p.id === projectId)?.name;
  const back = () => undoEach([before], (t) => api.updateTask(t.id, { project_id: t.project_id }), () => invalidateTasks(), () => "Could not put it back");
  toast.success(name ? `Moved to ${name}` : "Moved to the project", { description: before.title, action: { label: "Undo", onClick: back } });
}

export async function dropTask(target: DropTarget, taskId: string): Promise<void> {
  try {
    const before = target === "today" || target === "tomorrow" || target === "backlog" || target.startsWith("day:") ? await api.task(taskId).catch(() => null) : null;
    if (target === "today" || target === "tomorrow" || target.startsWith("day:")) {
      const day = target === "today" ? isoDay() : target === "tomorrow" ? addDays(isoDay(), 1) : target.slice(4);
      await api.moveTask(taskId, { scheduled_date: day });
      if (before) announceMove(before, `Planned for ${relativeDay(day)}`);
      else toast.success(`Planned for ${relativeDay(day)}`);
    } else if (target === "backlog") {
      await api.moveTask(taskId, { status: "backlog" });
      if (before) announceMove(before, "Moved to the backlog");
      else toast.success("Moved to the backlog");
    } else if (target === "sprint") {
      const sprint = await api.currentSprint();
      if (!sprint) {
        toast("No active or planned sprint", { description: "Create one on the Sprint page first." });
        return;
      }
      await api.addToSprint(sprint.id, [taskId], "committed");
      toast.success(`Committed to ${sprint.name}`);
    } else if (target.startsWith("goal:")) {
      await api.updateTask(taskId, { goal_id: target.slice(5) });
      void queryClient.invalidateQueries({ queryKey: ["goals"] });
      toast.success("Linked to the goal 🎯");
    } else if (target.startsWith("project:")) {
      await moveToProject(taskId, target.slice(8));
    } else {
      toast("Drop a note here to turn it into a prompt page");
      return;
    }
    invalidateTasks();
    invalidateTime();
  } catch (err) {
    toast.error((err as Error).message);
  }
}

/** A note dropped on the Prompt Book becomes a new page in the first book. */
export async function dropNoteOnBook(noteId: string): Promise<string | null> {
  try {
    const note = await api.note(noteId);
    if (note.locked || note.sealed) {
      // the page would hold the text unencrypted, in search and in what the AI reads
      toast.error("A locked note can’t be turned into a prompt page", { description: "Its text stays encrypted. Remove the lock first, or copy what you need by hand." });
      return null;
    }
    if (note.dialogue_page) {
      // a prompt page is read by the model, and the page of a review or dialogue is about one person
      toast.error("The page of a review or dialogue can’t be turned into a prompt page", { description: "It is about one person. Copy by hand what you need." });
      return null;
    }
    let books = await api.books();
    if (books.length === 0) books = [await api.createBook({ title: "My prompts", emoji: "📘" })];
    const page = await api.createNode({ book_id: books[0]!.id, kind: "page", title: note.title, body: withoutFormats(note.body) });
    void queryClient.invalidateQueries({ queryKey: ["book-tree"] });
    toast.success("Added to your Prompt Book", { description: note.title });
    return page.id;
  } catch (err) {
    toast.error((err as Error).message);
    return null;
  }
}

/** Props for an element that accepts native drops; `onOver` toggles a highlight. */
export function dropProps(target: DropTarget, onOver: (over: boolean) => void, after?: (pageId?: string) => void) {
  return {
    "data-drop-target": target,
    onDragOver: (e: DragEvent) => {
      const types = e.dataTransfer.types;
      if (types.includes(TASK_MIME) || (target === "book" && types.includes(NOTE_MIME))) {
        e.preventDefault();
        onOver(true);
      }
    },
    onDragLeave: () => onOver(false),
    onDrop: async (e: DragEvent) => {
      e.preventDefault();
      onOver(false);
      const taskId = e.dataTransfer.getData(TASK_MIME);
      const noteId = e.dataTransfer.getData(NOTE_MIME);
      if (taskId) {
        await dropTask(target, taskId);
        after?.();
      } else if (noteId && target === "book") after?.((await dropNoteOnBook(noteId)) ?? undefined);
    },
  };
}

/** For dnd-kit boards: if the card was released over a data-drop-target, handle it. */
export function dropOutsideBoard(e: DragEndEvent): boolean {
  const start = e.activatorEvent as PointerEvent;
  if (!("clientX" in start)) return false; // keyboard drags stay inside the board
  const x = start.clientX + e.delta.x;
  const y = start.clientY + e.delta.y;
  // The drag overlay sits under the pointer, so look through every layer.
  const el = document
    .elementsFromPoint(x, y)
    .map((n) => n.closest<HTMLElement>("[data-drop-target]"))
    .find((n): n is HTMLElement => !!n && !n.closest(".board, .week-grid, .tray"));
  const target = el?.dataset.dropTarget as DropTarget | undefined;
  if (!target) return false;
  void dropTask(target, String(e.active.id));
  return true;
}
