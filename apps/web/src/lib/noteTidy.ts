/** Weekly tidy of the Inbox: the data, and how to open it from anywhere (no React here). */
import { request } from "./api";
import type * as Api from "./api.gen";

export type TidyItem = Api.TidyItemOut;
export type TidySuggestion = Api.TidySuggestionOut;

export const tidyApi = {
  queue: () => request<Api.TidyOut>("GET", "/api/notes/tidy"),
  askModel: (id: string) => request<TidySuggestion>("POST", `/api/notes/tidy/${id}/model`),
};

const OPEN = "ppos-tidy-open";
export const openTidy = () => window.setTimeout(() => window.dispatchEvent(new Event(OPEN)), 0); // after a menu has closed
export function onOpenTidy(fn: () => void): () => void {
  window.addEventListener(OPEN, fn);
  return () => window.removeEventListener(OPEN, fn);
}
