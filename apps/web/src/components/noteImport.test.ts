// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { api, type ImportReport } from "../lib/api";
import { ImportReview } from "./noteImport";

vi.mock("sonner", () => ({ toast: Object.assign(vi.fn(), { success: vi.fn(), error: vi.fn() }) }));
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const report = (values: string[]): ImportReport => ({ created: [], updated: ["Plan"], skipped: [], renamed: [], kept_local: [], conflicts: [], errors: [], places: [], values, attachments_skipped: 0, attachments_imported: 0, dry_run: true });
const click = (name: string) => [...document.querySelectorAll("button")].find((b) => b.textContent === name)!;

it("shows each value kept or replaced, before the import and after it", async () => {
  const kept = "Plan · Due: kept “a”, the file has “b”";
  const over = "Plan · Due: was “a”, now “b” from the file";
  vi.spyOn(api, "importNotes").mockImplementation(async (_f, o) => report([o?.newer === "overwrite" ? over : kept]));
  const onClose = vi.fn();
  const root = createRoot(document.body.appendChild(document.createElement("div")));
  act(() => root.render(createElement(QueryClientProvider, { client: new QueryClient() }, createElement(ImportReview, { file: new File([], "v.zip"), report: report([kept]), onClose }))));
  expect(document.body.textContent).toContain(kept);
  expect(document.body.textContent).toContain("takes the file’s values");
  const select = document.querySelector("select")!;
  await act(async () => {
    select.value = "overwrite";
    select.dispatchEvent(new Event("change", { bubbles: true }));
  });
  expect(document.body.textContent).toContain(over);
  await act(async () => click("Import").click());
  expect(onClose).not.toHaveBeenCalled(); // what was replaced stays on screen until it is closed
  expect(document.body.textContent).toContain(over);
  act(() => click("Close").click());
  expect(onClose).toHaveBeenCalled();
  act(() => root.unmount());
});
