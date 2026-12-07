// @vitest-environment jsdom
import { Editor } from "@tiptap/core";
import { DOMParser as PMDOMParser } from "@tiptap/pm/model";
import { afterEach, describe, expect, it, vi } from "vitest";
import { apiFetch, bindSettled, captureBindFromUrl, getBind, setBind, signedUrl } from "./bind";
import { noteExtensions } from "./noteMarkdown";

afterEach(() => {
  localStorage.clear();
  window.history.replaceState(null, "", "/");
  setBind("");
  vi.unstubAllGlobals();
});

describe("the bind secret", () => {
  it("is taken from the URL fragment and removed from the address bar", () => {
    const secret = "A".repeat(43);
    window.history.replaceState(null, "", `/?x=1#ppos-bind=${secret}`);
    captureBindFromUrl();
    expect(getBind()).toBe(secret);
    expect(localStorage.getItem("ppos.bind")).toBe(secret);
    expect(window.location.hash).toBe("");
    expect(window.location.search).toBe("?x=1");
  });

  it("N8-1: a secret from the address replaces a stored one only after the server confirms it", async () => {
    const good = "G".repeat(43);
    const junk = "Z".repeat(43);
    setBind(good);
    const asked: string[] = [];
    vi.stubGlobal("fetch", async (_u: RequestInfo | URL, init?: RequestInit) => {
      const h = new Headers(init?.headers).get("X-PPOS-Bind") ?? "";
      asked.push(h);
      return new Response(JSON.stringify({ bound: h === "N".repeat(43) }));
    });
    window.history.replaceState(null, "", `/#ppos-bind=${junk}`);
    captureBindFromUrl();
    expect(window.location.hash).toBe(""); // dropped at once
    await bindSettled();
    expect(getBind()).toBe(good); // junk: the working secret stays
    window.history.replaceState(null, "", `/#ppos-bind=${"N".repeat(43)}`);
    captureBindFromUrl();
    await bindSettled();
    expect(getBind()).toBe("N".repeat(43)); // a real new pairing replaces it
    expect(asked).toEqual([junk, "N".repeat(43)]);
  });

  it("leaves other fragments (the app's routes) alone", () => {
    window.history.replaceState(null, "", "/#/notes/1");
    captureBindFromUrl();
    expect(window.location.hash).toBe("#/notes/1");
    expect(getBind()).toBe("");
  });

  it("is sent on this app's API calls only", async () => {
    const seen: Array<[string, string | null]> = [];
    vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
      seen.push([String(input), new Headers(init?.headers).get("X-PPOS-Bind")]);
      return new Response("{}");
    });
    await apiFetch("/api/tasks");
    expect(seen.pop()).toEqual(["/api/tasks", null]); // pairing off: no header
    setBind("s3cret-s3cret-s3cret-s3cret");
    await apiFetch("/api/tasks", { method: "POST", headers: { "Content-Type": "application/json" } });
    expect(seen.pop()).toEqual(["/api/tasks", "s3cret-s3cret-s3cret-s3cret"]);
    await apiFetch("https://example.org/api/x");
    expect(seen.pop()![1]).toBeNull(); // never to another site
  });

  it("signs a path through the server once, then reuses the answer", async () => {
    setBind("s3cret-s3cret-s3cret-s3cret");
    const fetchMock = vi.fn(async () => new Response(JSON.stringify({ urls: ["/api/x/1.png?_dev=d&_exp=1&_sig=ab"] })));
    vi.stubGlobal("fetch", fetchMock);
    expect(await signedUrl("/api/x/1.png")).toContain("_sig=");
    expect(await signedUrl("/api/x/1.png")).toContain("_sig=");
    expect(fetchMock).toHaveBeenCalledTimes(1);
    setBind("");
    expect(await signedUrl("/api/x/2.png")).toBe("/api/x/2.png"); // no secret: the plain path
  });
});

describe("pictures in a note", () => {
  it("are drawn without a plain src (so no unsigned request) and read back from data-ppos-src", () => {
    const e = new Editor({ extensions: noteExtensions(), content: "![dot](/api/notes/files/a.png) and ![web](https://example.org/a.png)" });
    const html = e.getHTML();
    expect(html).toContain('data-ppos-src="/api/notes/files/a.png"');
    expect(html).not.toMatch(/(?<![-\w])src="\/api\//);
    expect(html).toContain('src="https://example.org/a.png"');
    const md = (e.storage as { markdown: { getMarkdown: () => string } }).markdown.getMarkdown();
    expect(md).toContain("![dot](/api/notes/files/a.png)");
    // what a paste (or a copy from another note) reads back
    const doc = PMDOMParser.fromSchema(e.schema).parse(new DOMParser().parseFromString(html, "text/html").body);
    let src = "";
    doc.descendants((n) => {
      if (n.type.name === "image" && !src) src = String(n.attrs.src);
    });
    expect(src).toBe("/api/notes/files/a.png");
    e.destroy();
  });
});
