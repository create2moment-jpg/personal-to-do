import type { ApplyIdeasIn, ApplySummaryIn, ApplyThemesIn, IdeasOut, ItemsOut, MindMapPlanIn, MindMapPlanOut, ToMindMapIn, NoteMadeOut, SummaryOut, TasksOut, ThemesOut, ToNoteIn, ToTasksIn, UndoOut } from "../../../lib/api.gen";
import { ApiError, request } from "../../../lib/api";

export type Asked = { tasks: Omit<ToTasksIn, "key">; note: Omit<ToNoteIn, "key">; themes: Omit<ApplyThemesIn, "key">; mindmap: Omit<ToMindMapIn, "key">; ideas: Omit<ApplyIdeasIn, "key">; summary: Omit<ApplySummaryIn, "key"> };
export type Made = { tasks: TasksOut; note: NoteMadeOut; themes: ItemsOut; mindmap: ItemsOut; ideas: ItemsOut; summary: NoteMadeOut };
export type What = keyof Asked;

const newKey = () => Array.from(crypto.getRandomValues(new Uint8Array(16)), (b) => b.toString(16).padStart(2, "0")).join("");
/** Requests whose answer never came. Asked again, they carry the same key, so the server makes nothing twice. */
const unanswered = new Map<string, string>();

/** Make something from a board. All of it or nothing. */
export async function makeOutcome<W extends What>(boardId: string, what: W, body: Asked[W]): Promise<Made[W]> {
  const path = `/api/boards/${boardId}/outcomes/${what}`;
  const asked = path + JSON.stringify(body);
  const key = unanswered.get(asked) ?? newKey();
  unanswered.set(asked, key);
  const send = () => request<Made[W]>("POST", path, { ...body, key });
  try {
    const made = await send().catch((e: unknown) => {
      if (e instanceof ApiError) throw e;
      return send(); // no answer: the same request once more
    });
    unanswered.delete(asked);
    return made;
  } catch (e) {
    if (e instanceof ApiError && e.status < 500) unanswered.delete(asked); // refused: nothing was made
    throw e;
  }
}

export const mindMapPlan = (body: MindMapPlanIn) => request<MindMapPlanOut>("POST", "/api/boards/outcomes/mindmap-plan", body);
export const undoOutcome = (undo: string) => request<UndoOut>("POST", "/api/boards/outcomes/undo", { undo });

export type Scope = { frame_id?: string; item_ids?: string[] };
const proposal = <T>(id: string, what: string, body: object, signal: AbortSignal) => request<T>("POST", `/api/boards/${id}/brainstorm/${what}`, body, false, true, signal);
export const propose = {
  themes: (id: string, s: Scope, signal: AbortSignal) => proposal<ThemesOut>(id, "themes", s, signal),
  ideas: (id: string, s: Scope, signal: AbortSignal) => proposal<IdeasOut>(id, "ideas", { ...s, count: 6 }, signal),
  summary: (id: string, s: Scope, signal: AbortSignal) => proposal<SummaryOut>(id, "summary", s, signal),
};
