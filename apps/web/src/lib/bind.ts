import { buildToSend, markOutdated } from "./appVersion";
import { useEffect, useState } from "react";
import { lookForDiskFull } from "./diskFull";
import { dataToSend, markRestored, RESTORED_MESSAGE, seeData } from "./restoreGuard";

/**
 * The bind secret (threat model T3, NM3).
 *
 * The device cookie is sent by the browser to EVERY port on 127.0.0.1, so another local server could
 * capture and replay it. Pairing therefore also hands this page a second secret, in the URL fragment of
 * the redirect (a fragment is never sent to any server). It is kept in localStorage (isolated per origin,
 * port included) and goes with every API call as `X-PPOS-Bind`. Without pairing (tests, throw-away setups)
 * there is no secret and nothing changes.
 */
const KEY = "ppos.bind";
const FRAGMENT = /^#ppos-bind=([A-Za-z0-9_-]{20,200})$/;
let memory = ""; // when localStorage is blocked the secret lives as long as this page

let capturing: Promise<void> = Promise.resolve();
/** Resolves once a secret taken from the address has been checked and stored or dropped. */
export function bindSettled(): Promise<void> {
  return capturing;
}

/** Does the server accept this secret for this browser's device cookie? (`/api/pair/status` with the candidate header.) */
async function secretWorks(secret: string): Promise<boolean> {
  try {
    const res = await fetch("/api/pair/status", { cache: "no-store", headers: { "X-PPOS-Bind": secret } });
    if (!res.ok) return false;
    return ((await res.json()) as { bound?: boolean }).bound === true;
  } catch {
    return false;
  }
}

/** Take the secret out of the address bar (`/#ppos-bind=…`) and remove it from the URL. Runs once, first.
 *  A secret that is already stored is replaced only after the server has confirmed the new one, so a link from any
 *  web page with a junk fragment can never sign this browser out. */
export function captureBindFromUrl(): void {
  const m = FRAGMENT.exec(window.location.hash);
  if (!m) return;
  const candidate = m[1]!;
  try {
    window.history.replaceState(null, "", window.location.pathname + window.location.search);
  } catch {
    /* only the clean-up failed */
  }
  if (!getBind()) {
    setBind(candidate); // nothing to lose: a first pairing
    return;
  }
  capturing = secretWorks(candidate).then((ok) => {
    if (ok) {
      setBind(candidate);
      forgetSigned();
    }
  });
}

export function getBind(): string {
  try {
    return localStorage.getItem(KEY) || memory;
  } catch {
    return memory;
  }
}

export function setBind(secret: string): void {
  memory = secret;
  try {
    localStorage.setItem(KEY, secret);
  } catch {
    /* kept in memory */
  }
}

/** Is `input` a call to this app's API (not another site)? */
function isApi(input: RequestInfo | URL): boolean {
  const raw = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
  try {
    const u = new URL(raw, window.location.href);
    return u.origin === window.location.origin && u.pathname.startsWith("/api/");
  } catch {
    return false;
  }
}

/** `fetch` for this app's API: adds the bind secret (when this browser has one), and to a change the version of the app and
 *  the state of the data this page was loaded from. Use it for EVERY /api call. Throws `RESTORED_MESSAGE` when the server
 *  refused a change because the data was restored since. `addsOnly`: for adding something new after a restore (held text). */
export async function apiFetch(input: RequestInfo | URL, init: RequestInit = {}, how: { addsOnly?: boolean } = {}): Promise<Response> {
  const res = await send(input, init, how.addsOnly);
  lookForDiskFull(res);
  return res;
}

function send(input: RequestInfo | URL, init: RequestInit, addsOnly?: boolean): Promise<Response> {
  if (!isApi(input)) return fetch(input, init);
  const secret = getBind();
  const changes = !["GET", "HEAD"].includes((init.method ?? (input instanceof Request ? input.method : "GET")).toUpperCase());
  const build = changes ? buildToSend() : null;
  const data = changes && !addsOnly ? dataToSend() : null;
  if (!secret && !build && !data) return fetch(input, init).then(look);
  const headers = new Headers(init.headers ?? (input instanceof Request ? input.headers : undefined));
  if (secret) headers.set("X-PPOS-Bind", secret);
  if (build) headers.set("X-PPOS-Build", build);
  if (data) headers.set("X-PPOS-Data", data);
  return fetch(input, { ...init, headers }).then(look);
}

/** What an answer says besides its content. */
function look(res: Response): Response {
  if (res.headers?.has("X-PPOS-Updated")) markOutdated();
  if (res.headers?.has("X-PPOS-Restored")) {
    markRestored();
    throw new Error(RESTORED_MESSAGE);
  }
  seeData(res.headers?.get("X-PPOS-Data"));
  return res;
}

// ---- URLs for what cannot send a header: pictures, downloads, links that open a file ----

const TTL_MS = 240_000; // the server's signed URLs live 5 minutes: reuse one for 4
const cache = new Map<string, { url: string; until: number }>();
const pending = new Map<string, Promise<string>>();

/**
 * A URL the browser can load without our header: short-lived and signed by the server for this device and this
 * path. Without a bind secret (pairing off) the path itself is returned.
 */
export async function signedUrl(path: string): Promise<string> {
  if (!getBind() || !path.startsWith("/api/")) return path;
  const hit = cache.get(path);
  if (hit && hit.until > Date.now()) return hit.url;
  let p = pending.get(path);
  if (!p) {
    p = (async () => {
      const res = await apiFetch("/api/pair/sign", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ paths: [path] }) });
      if (!res.ok) throw new Error(`could not sign ${path} (${res.status})`);
      const url = ((await res.json()) as { urls: string[] }).urls[0]!;
      cache.set(path, { url, until: Date.now() + TTL_MS });
      return url;
    })().finally(() => pending.delete(path));
    pending.set(path, p);
  }
  return p;
}

/** Forget signed URLs (a new secret was stored). */
export function forgetSigned(): void {
  cache.clear();
}

/** The `src` / `href` to use for an API path: immediately when no secret is needed, else after signing (undefined meanwhile). */
export function useSignedUrl(path: string | undefined): string | undefined {
  const [url, setUrl] = useState<string | undefined>(() => (path && !getBind() ? path : undefined));
  useEffect(() => {
    if (!path) {
      setUrl(undefined);
      return;
    }
    if (!getBind()) {
      setUrl(path);
      return;
    }
    let live = true;
    void signedUrl(path)
      .then((u) => live && setUrl(u))
      .catch(() => live && setUrl(undefined));
    return () => {
      live = false;
    };
  }, [path]);
  return url;
}

/** Set an <img>'s source (a DOM image made outside React): signed first when the path is an API path. */
export function setImgSrc(img: HTMLImageElement, src: string | null | undefined): void {
  img.dataset.want = src ?? "";
  if (!src) {
    img.removeAttribute("src");
    return;
  }
  if (!src.startsWith("/api/") || !getBind()) {
    img.setAttribute("src", src);
    return;
  }
  void signedUrl(src)
    .then((u) => {
      if (img.dataset.want === src) img.setAttribute("src", u);
    })
    .catch(() => undefined);
}

/** Open or save a file behind the API (a download, an original): signs the URL first, then follows it. */
export async function openApiFile(path: string, opts: { download?: string; newTab?: boolean } = {}): Promise<void> {
  const url = await signedUrl(path);
  const a = document.createElement("a");
  a.href = url;
  if (opts.download) a.download = opts.download;
  if (opts.newTab) {
    a.target = "_blank";
    a.rel = "noreferrer";
  }
  document.body.appendChild(a);
  a.click();
  a.remove();
}

/**
 * A safety net for pictures that appear in the page as raw HTML or Markdown previews (`<img src="/api/…">`): such a
 * picture is re-pointed to a signed address. The editor and the boards sign their pictures themselves, before the
 * first request, so this only catches what they do not.
 */
export function signStrayImages(): void {
  if (typeof MutationObserver === "undefined" || !getBind()) return;
  const fix = (img: HTMLImageElement) => {
    const src = img.getAttribute("src") ?? "";
    if (!src.startsWith("/api/") || src.includes("_sig=")) return;
    setImgSrc(img, src);
  };
  const scan = (node: Node) => {
    if (node instanceof HTMLImageElement) fix(node);
    else if (node instanceof Element) node.querySelectorAll("img").forEach(fix);
  };
  new MutationObserver((records) => {
    for (const r of records) {
      if (r.type === "attributes") scan(r.target);
      else r.addedNodes.forEach(scan);
    }
  }).observe(document.documentElement, { subtree: true, childList: true, attributes: true, attributeFilter: ["src"] });
}
