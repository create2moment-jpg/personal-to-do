// @vitest-environment jsdom
import { act, createElement, useLayoutEffect } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { BoardItem } from "../../lib/board";
import { geometryStep, History } from "../../lib/boardHistory";
import { useSmart } from "./useSmart";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
beforeEach(() => void vi.useFakeTimers());
afterEach(() => void vi.useRealTimers());

const sticky = (id: string, x: number, y: number): BoardItem => ({ id, kind: "sticky", x, y, w: 160, h: 90, z: 1, text: id, color: "blue", style: {}, ref_type: null, ref_id: null, from_id: null, to_id: null });

it("suggests after a drop that was released before the last move's effects had run", () => {
  const before = [sticky("a", 100, 150), sticky("b", 340, 150), sticky("c", 580, 260)];
  const moved = before.map((i) => (i.id === "c" ? { ...i, y: 164 } : i));
  const history = { current: new History() };
  const itemsRef = { current: before };
  const none = new Set<string>();
  let hint: string | undefined;
  function Screen({ items, drag, release }: { items: BoardItem[]; drag: object | null; release?: boolean }) {
    // a layout effect runs after the render and before its effects: where a quick release lands
    useLayoutEffect(() => {
      if (release) history.current.record(geometryStep(before, moved, new Set(["c"])));
    }, [release]);
    itemsRef.current = items;
    const board = { boardId: "t", smart: true, items, itemsRef, sel: none, drag, editing: null, cell: null, tool: "select", presenting: null, voting: false, openComment: null, finder: null, steps: null, history, announce: () => undefined, update: () => undefined, stage: { current: null } };
    hint = useSmart(board as unknown as Parameters<typeof useSmart>[0]).proposal?.text;
    return null;
  }
  const root = createRoot(document.createElement("div"));
  const show = (items: BoardItem[], drag: object | null, release?: boolean) => act(() => root.render(createElement(Screen, { items, drag, release })));
  show(before, null);
  show(before, { mode: "move" });
  show(moved, { mode: "move" }, true);
  show([...moved], null);
  act(() => void vi.advanceTimersByTime(1100));
  expect(hint).toBe("Line up these 3");
  act(() => root.unmount());
});

it("a focused checkbox does not hold a suggestion back; a text field does until it is left", () => {
  const before = [sticky("a", 100, 150), sticky("b", 340, 150), sticky("c", 580, 260)];
  const moved = before.map((i) => (i.id === "c" ? { ...i, y: 164 } : i));
  for (const type of ["checkbox", "text"]) {
    const field = document.body.appendChild(document.createElement("input"));
    field.type = type;
    const history = { current: new History() };
    const itemsRef = { current: before };
    const none = new Set<string>();
    let hint: string | undefined;
    function Screen({ items }: { items: BoardItem[] }) {
      itemsRef.current = items;
      const board = { boardId: "t", smart: true, items, itemsRef, sel: none, drag: null, editing: null, cell: null, tool: "select", presenting: null, voting: false, openComment: null, finder: null, steps: null, history, announce: () => undefined, update: () => undefined, stage: { current: null } };
      hint = useSmart(board as unknown as Parameters<typeof useSmart>[0]).proposal?.text;
      return null;
    }
    const root = createRoot(document.createElement("div"));
    act(() => root.render(createElement(Screen, { items: before })));
    field.focus();
    history.current.record(geometryStep(before, moved, new Set(["c"])));
    act(() => root.render(createElement(Screen, { items: moved })));
    act(() => void vi.advanceTimersByTime(1100));
    expect(hint).toBe(type === "text" ? undefined : "Line up these 3");
    act(() => field.blur());
    act(() => void vi.advanceTimersByTime(1100));
    expect(hint).toBe("Line up these 3");
    act(() => root.unmount());
    field.remove();
  }
});
