// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, createElement, type ReactElement } from "react";
import { createRoot } from "react-dom/client";
import { toast } from "sonner";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { api, ApiError } from "../../lib/api";
import { type Property, propsApi, type Value } from "../../lib/noteProps";
import { NoteTable } from "./NoteTable";
import { PropertyStrip } from "./PropertyStrip";
import { useSetValue, ValueEditor } from "./PropertyValue";

vi.mock("sonner", () => ({ toast: Object.assign(vi.fn(), { success: vi.fn(), error: vi.fn() }) }));
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const prop = (id: string, type: Property["type"]): Property => ({ id, name: id, type, options: [], position: 0 });
let done: (() => void)[] = [];
beforeEach(() => void vi.spyOn(api, "people").mockResolvedValue([]));
afterEach(() => {
  done.forEach((d) => d());
  done = [];
  document.body.innerHTML = "";
  vi.restoreAllMocks();
});

function mount(el: ReactElement, client = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity } } })) {
  const root = createRoot(document.body.appendChild(document.createElement("div")));
  const show = (next: ReactElement | null) => act(() => root.render(createElement(QueryClientProvider, { client }, next)));
  show(el);
  done.push(() => act(() => root.unmount()));
  return show;
}
const field = (label: string) => document.querySelector<HTMLInputElement>(`input[aria-label="${label}"]`)!;
const type = (label: string, value: string) =>
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(field(label), value);
    field(label).dispatchEvent(new Event("input", { bubbles: true }));
  });
const enter = () => act(() => void document.querySelector("form.np-type")!.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })));
const editor = (p: Property, value: Value, onCommit: (v: Value, was: Value) => void) =>
  createElement(ValueEditor, { note: "n", prop: p, value, people: [], anchor: document.body, onCommit, onClose: () => undefined });

it("saves over the value it was opened with, so a change from another window is a conflict", () => {
  const saved = vi.fn();
  const show = mount(editor(prop("Text", "text"), "first", saved));
  show(editor(prop("Text", "text"), "changed elsewhere", saved));
  type("Text", "mine");
  enter();
  expect(saved).toHaveBeenCalledWith("mine", "first");
});

it("does not guess what 1,000 means: the text stays, with a word why", () => {
  const saved = vi.fn();
  mount(editor(prop("Number", "number"), null, saved));
  type("Number", "1,000");
  enter();
  expect(saved).not.toHaveBeenCalled();
  expect(field("Number").value).toBe("1,000");
  expect(document.querySelector("[role=alert]")?.textContent).toContain("Write it like");
});

it("saves a date that was typed just before the panel was closed", () => {
  const saved = vi.fn();
  const show = mount(editor(prop("Due", "date"), null, saved));
  type("Due", "2027-05-05");
  show(null);
  expect(saved).toHaveBeenCalledWith("2027-05-05", null);
});

it("opens with the text that could not be saved, to try again", async () => {
  const set = vi.spyOn(propsApi, "set").mockRejectedValue(new Error("offline"));
  const p = prop("Remark", "text");
  let save!: ReturnType<typeof useSetValue>;
  function Harness({ open }: { open: boolean }) {
    save = useSetValue();
    return open ? createElement(ValueEditor, { note: "f", prop: p, value: null, people: [], anchor: document.body, onCommit: (v: Value, was: Value) => save("f", p, v, was, []), onClose: () => undefined }) : null;
  }
  const show = mount(createElement(Harness, { open: true }));
  type("Remark", "long words");
  enter();
  await act(async () => void (await new Promise((r) => setTimeout(r, 0))));
  expect(set).toHaveBeenCalled();
  show(createElement(Harness, { open: false }));
  show(createElement(Harness, { open: true }));
  expect(field("Remark").value).toBe("long words");
});

it("never saves to another note than the one the editor was opened on", () => {
  const set = vi.spyOn(propsApi, "set").mockResolvedValue({ value: "x" });
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity } } });
  client.setQueryData(["note-property-defs"], [prop("Text", "text")]);
  client.setQueryData(["note-table-settings"], {});
  for (const id of ["a", "b"]) client.setQueryData(["note-props", id], { locked: false, sealed: false, values: { Text: id }, choices: {} });
  const strip = (id: string) => createElement(PropertyStrip, { note: { id } });
  const show = mount(strip("a"), client);
  act(() => document.querySelector<HTMLElement>("button.np-value")!.click());
  type("Text", "for a");
  show(strip("b"));
  if (document.querySelector("form.np-type")) enter();
  return new Promise<void>((r) => setTimeout(r, 0)).then(() => expect(set.mock.calls.map((c) => c[0])).toEqual(["a"]));
});

it("says a new note was made when only its value failed, and does not offer the title again", async () => {
  vi.spyOn(propsApi, "set").mockRejectedValue(new Error("offline"));
  const create = vi.spyOn(api, "createNote").mockResolvedValue({ id: "new" } as Awaited<ReturnType<typeof api.createNote>>);
  vi.spyOn(propsApi, "table").mockResolvedValue([]);
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity } } });
  client.setQueryData(["note-property-defs"], [prop("Signed", "yesno")]);
  client.setQueryData(["note-table-settings"], { "home:inbox": { group: "Signed" } });
  mount(createElement(NoteTable, { place: "home:inbox", filter: { home: "inbox" }, onOpen: () => undefined, onTotal: () => undefined }), client);
  await act(async () => void (await new Promise((r) => setTimeout(r, 0))));
  type("New note in Yes", "Plan");
  await act(async () => {
    field("New note in Yes").dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    await new Promise((r) => setTimeout(r, 0));
  });
  expect(create).toHaveBeenCalledTimes(1);
  expect(field("New note in Yes").value).toBe("");
  expect(vi.mocked(toast.error).mock.calls[0]?.[0]).toContain("but its Signed was not set");
});

const tick = () => act(async () => void (await new Promise((r) => setTimeout(r, 0))));

function saver() {
  let save!: ReturnType<typeof useSetValue>;
  mount(createElement(() => ((save = useSetValue()), null)));
  return (...args: Parameters<ReturnType<typeof useSetValue>>) => act(() => save(...args));
}

it("sends the original value too, so that a change from another window is said", async () => {
  const set = vi.spyOn(propsApi, "set").mockRejectedValue(new ApiError(409, "changed"));
  vi.mocked(toast.error).mockClear();
  saver()("n", prop("Signed", "yesno"), true, true, []);
  await tick();
  expect(set).toHaveBeenCalledWith("n", "Signed", true, true, false, undefined);
  expect(vi.mocked(toast.error).mock.calls[0]?.[0]).toContain("changed elsewhere");
});

it("sends a choice's name and colour with its Undo, should a lock have taken it out", async () => {
  const set = vi.spyOn(propsApi, "set").mockResolvedValue({ value: null });
  vi.mocked(toast.success).mockClear();
  const p: Property = { ...prop("Client", "choice"), options: [{ id: "x", name: "ACME", color: "red", gone: false }] };
  saver()("n", p, null, "x", []);
  await tick();
  const action = (vi.mocked(toast.success).mock.calls[0]![1] as unknown as { action: { onClick: () => void } }).action;
  act(() => action.onClick());
  await tick();
  expect(set).toHaveBeenLastCalledWith("n", "Client", "x", null, true, { name: "ACME", color: "red" });
});

it("saves a date that was cleared just before the panel was closed", () => {
  const saved = vi.fn();
  const show = mount(editor(prop("Due", "date"), "2027-05-05", saved));
  type("Due", "");
  show(null);
  expect(saved).toHaveBeenCalledWith(null, "2027-05-05");
});

it("leaves the date as it was when it is closed half typed", () => {
  const saved = vi.fn();
  const show = mount(editor(prop("Due", "date"), "2027-05-05", saved));
  Object.defineProperty(field("Due"), "validity", { value: { badInput: true } });
  type("Due", "");
  show(null);
  expect(saved).not.toHaveBeenCalled();
});
