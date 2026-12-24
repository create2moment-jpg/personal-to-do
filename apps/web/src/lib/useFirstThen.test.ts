// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, createElement as h, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { flushSync } from "react-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { BoardList } from "../components/board/BoardList";
import { UiContext, type UiActions } from "./ui-store";
import { TodayContext, type TodayCtx } from "../views/today/ctx";
import { TrayWidget } from "../views/today/widgets";

/** How many rows are drawn with the page, and that the rest follow. */
const board = (i: number) => ({ id: `b${i}`, title: `Board ${i}`, item_count: 0, locked: false, starred: false, is_template: false, created_at: "2026-01-01T00:00:00Z", updated_at: "2026-01-01T00:00:00Z", version: 1 });

let root: ReturnType<typeof createRoot>;
let box: HTMLElement;
beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = false;
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "requestAnimationFrame", "cancelAnimationFrame", "setInterval", "clearInterval"] });
  vi.stubGlobal("fetch", () => new Promise(() => {})); // nothing is answered: what is shown comes from the cache below
  box = document.body.appendChild(document.createElement("div"));
  root = createRoot(box);
});
afterEach(() => {
  root.unmount();
  box.remove();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

const draw = (node: ReactNode, qc = new QueryClient()) =>
  flushSync(() => root.render(h(QueryClientProvider, { client: qc }, h(UiContext.Provider, { value: {} as UiActions }, node))));
/** The page is on the screen, then what waited for that runs. */
const later = async () => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  await act(async () => void (await vi.advanceTimersByTimeAsync(300)));
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = false;
};

const boards = () => {
  const qc = new QueryClient();
  qc.setQueryData(["boards"], Array.from({ length: 70 }, (_, i) => board(i)));
  return qc;
};
const cards = () => box.querySelectorAll(".board-grid > li").length;

describe("long lists", () => {
  it("the board list draws 20 boards with the page and the rest just after", async () => {
    draw(h(BoardList), boards());
    await Promise.resolve();
    expect(cards()).toBe(20);
    await later();
    expect(cards()).toBe(70);
  });

  it("printing draws the rest at once", async () => {
    draw(h(BoardList), boards());
    await new Promise<void>((r) => queueMicrotask(r));
    flushSync(() => {}); // the effect that listens has run
    expect(cards()).toBe(20);
    window.dispatchEvent(new Event("beforeprint"));
    expect(cards()).toBe(70);
  });

  it("Overdue and Due draw 20 cards each with the page, say the whole count, and then have them all", async () => {
    const tasks = (name: string) => Array.from({ length: 50 }, (_, i) => ({ id: `${name}${i}`, status: "planned" }));
    const columns = { overdue: tasks("o"), due: tasks("d"), backlog: [] };
    const card = (t: { id: string }, list: string) => h("div", { key: t.id, "data-row": list });
    const ctx = { day: "2026-03-02", isToday: true, data: { overdue: columns.overdue }, columns, backlogTotal: 0, overContainer: null, activeTask: null, card } as unknown as TodayCtx;
    draw(h(TodayContext.Provider, { value: ctx }, h(TrayWidget)));
    const drawn = (list: string) => box.querySelectorAll(`[data-row="${list}"]`).length;
    expect([drawn("overdue"), drawn("due")]).toEqual([20, 20]);
    expect(box.textContent).toContain("Overdue · 50");
    expect(box.textContent).toContain("Due · 50");
    await later();
    expect([drawn("overdue"), drawn("due")]).toEqual([50, 50]);
  });
});
