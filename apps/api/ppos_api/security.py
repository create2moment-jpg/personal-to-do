"""Local access protection (threat model T3-T5).

- A per-install secret token guards every /api call (and /docs). Scripts send
  ``Authorization: Bearer <token>``.
- Browsers are signed in by PAIRING (the default, ``PPOS_REQUIRE_PAIRING=true``): ``ppos serve``
  opens the browser with a one-time link ``/?pair=<code>`` (``ppos pair`` prints a new one). A code
  works once and for ten minutes; opening it gives that browser its own device key as a long-lived
  (about a year) HttpOnly, SameSite=Strict cookie and redirects to a clean URL, so other users of
  this computer, and anyone else who can reach the port, get nothing. ``ppos pair --list`` shows the
  paired browsers, ``--revoke <id>`` signs one out, ``--reset`` signs all out. A browser that is
  already paired keeps its device when it opens another pairing link (``ppos serve`` opens one on
  every start), so the list does not fill up with copies and no other browser is ever pushed out.
  The API token is accepted only in the ``Authorization`` header (scripts), never as a cookie, so
  revoking or resetting browsers really signs them out.
- **Bind secret (NM3).** Cookies go to every port of ``127.0.0.1``, so another local server could
  capture the device cookie and replay it. Pairing therefore also makes a per-device *bind secret*,
  handed to the page in the redirect's URL fragment (never sent to a server) and kept in the page's
  ``localStorage`` (isolated per origin, port included). With pairing on, a device cookie is only
  honoured together with ``X-PPOS-Bind: <secret>`` (401 ``bind_required`` / ``bind_invalid``
  otherwise). Images and downloads, which cannot carry a header, use short-lived signed URLs
  (``POST /api/pair/sign``): an HMAC over device id, path and expiry, keyed from the bind secret's
  stored hash and valid only together with the device cookie. A browser paired before this existed
  can bind itself once (``POST /api/pair/bind``, same-origin request only), or re-pair. The bearer
  token path (scripts) is unchanged.
- Only with the explicit opt-out ``PPOS_REQUIRE_PAIRING=false`` (tests, throw-away setups) is the
  API token handed to the page as a cookie, and then only when the server is bound to loopback AND
  the peer is loopback AND the Host header names a loopback address (``127.0.0.1``, ``localhost``,
  ``[::1]``): a local reverse proxy forwarding a remote client never gets it.
- ``/healthz`` answers ``{"status": "ok"}`` without a token (container health checks); it
  reveals nothing else.
- The Host header must name this machine (loopback, a configured name or, on a
  network bind, an IP address): this defeats DNS-rebinding attacks.
- State-changing requests from a foreign Origin are refused (CSRF): the Origin must be this
  server's own origin, scheme, host AND port; another port on localhost is a foreign site. The
  Vite dev server's origins are trusted only with ``PPOS_DEV=true`` (or when listed in
  ``PPOS_CORS_ORIGINS``); through the dev proxy the Host header carries the dev port, so
  ``npm run dev`` works without either.
- Every response carries a strict Content-Security-Policy, nosniff and
  frame-ancestors 'none'.
"""

from __future__ import annotations

import hmac
import ipaddress
import logging
import re
import socket
import time
from collections.abc import Awaitable, Callable
from urllib.parse import unquote, urlencode, urlparse

from fastapi import APIRouter, FastAPI, Request, Response
from fastapi.responses import HTMLResponse, JSONResponse

from ppos.infrastructure.api_token import token_path
from ppos.infrastructure.config import Settings
from ppos.infrastructure.pairing import (
    DEVICE_COOKIE_MAX_AGE,
    MAX_DEVICES,
    SIGNED_URL_TTL,
    TooManyDevicesError,
    redeem_pairing,
    redeem_pairing_code,
)
from ppos_api.deps import current_workspace
from ppos_api.workspace import Workspace

__all__ = [
    "BIND_HEADER",
    "COOKIE",
    "DEVICE_COOKIE",
    "MaskPairingCodes",
    "PathOnly",
    "install",
    "is_loopback",
    "lan_addresses",
    "pairing_url",
    "pairing_urls",
    "token_path",
]

COOKIE = "ppos_token"
BIND_HEADER = "x-ppos-bind"  # sent by the page on every API call (the value is the bind secret)
BIND_FRAGMENT = "ppos-bind"  # `/#ppos-bind=<secret>` in the pairing redirect
# answered without a bind secret (the page needs them to get one)
BIND_FREE = ("/api/pair/status", "/api/pair/bind")
# the name of earlier versions; this install's cookie is `ppos_device_<install id>`
DEVICE_COOKIE = "ppos_device"
LOCAL_HOSTS = {"127.0.0.1", "localhost", "::1"}
SAFE_METHODS = {"GET", "HEAD", "OPTIONS"}


class MaskPairingCodes(logging.Filter):
    """Keeps pairing codes out of the access log (`GET /?pair=<code>`)."""

    _CODE = re.compile(r"([?&]pair=)[^&\s\"]+")

    def filter(self, record: logging.LogRecord) -> bool:
        if isinstance(record.args, tuple):
            record.args = tuple(
                self._CODE.sub(r"\1***", a) if isinstance(a, str) else a for a in record.args
            )
        if isinstance(record.msg, str):
            record.msg = self._CODE.sub(r"\1***", record.msg)
        return True


class PathOnly(logging.Filter):
    """The access log says which address was asked for, never what was searched or filtered."""

    def filter(self, record: logging.LogRecord) -> bool:
        if isinstance(record.args, tuple):
            record.args = tuple(
                a.split("?", 1)[0] if isinstance(a, str) and a.startswith("/") else a
                for a in record.args
            )
        return True


def log_paths_only() -> None:
    """On the logger itself, so it holds however the server was started."""
    log = logging.getLogger("uvicorn.access")
    if not any(isinstance(f, PathOnly) for f in log.filters):
        log.addFilter(PathOnly())


def _hostname(value: str) -> str:
    value = value.strip().lower()
    if value.startswith("["):  # [::1]:8765
        return value[1 : value.index("]")] if "]" in value else value
    return value.rsplit(":", 1)[0] if value.count(":") == 1 else value


def is_loopback(host: str | None) -> bool:
    """True for 127.0.0.0/8, ::1 and "localhost" (an address, not a Host header)."""
    if not host:
        return False
    host = host.strip().lower().strip("[]")
    if host == "localhost":
        return True
    try:
        ip = ipaddress.ip_address(host)
    except ValueError:
        return False
    if isinstance(ip, ipaddress.IPv6Address) and ip.ipv4_mapped:
        ip = ip.ipv4_mapped
    return ip.is_loopback


def bound_to_loopback(settings: Settings, host: str | None = None) -> bool:
    return is_loopback(host or settings.host)


def lan_addresses() -> list[str]:
    """This machine's non-loopback IPv4 addresses (no traffic is sent)."""
    found: list[str] = []

    def add(addr: str) -> None:
        if addr and not addr.startswith("127.") and addr not in found:
            found.append(addr)

    try:  # the address used to reach "the internet": the usual LAN address, first in the list
        with socket.socket(socket.AF_INET, socket.SOCK_DGRAM) as s:
            s.connect(("192.0.2.1", 9))  # TEST-NET-1: a UDP connect only picks a route
            add(s.getsockname()[0])
    except OSError:
        pass
    try:
        for info in socket.getaddrinfo(socket.gethostname(), None, socket.AF_INET):
            add(str(info[4][0]))
    except OSError:
        pass
    return found


def pairing_urls(host: str, port: int, code: str, base_url: str | None = None) -> list[str]:
    """Links that pair a browser: one per LAN address when bound to every interface."""
    query = urlencode({"pair": code})
    if base_url:
        return [f"{base_url.rstrip('/')}/?{query}"]
    everywhere = host in ("0.0.0.0", "::", "")  # noqa: S104 - comparing, not binding
    shown = (lan_addresses() or ["127.0.0.1"]) if everywhere else [host]
    return [f"http://{h}:{port}/?{query}" for h in shown]


def pairing_url(host: str, port: int, code: str) -> str:
    return pairing_urls(host, port, code)[0]


def _port_of(netloc: str, scheme: str) -> int | None:
    """The port in a Host header or Origin (the scheme's default when none is written)."""
    value = netloc.strip().lower()
    if value.startswith("["):
        rest = value[value.index("]") + 1 :] if "]" in value else ""
    else:
        rest = ":" + value.rsplit(":", 1)[1] if value.count(":") == 1 else ""
    if rest.startswith(":") and rest[1:].isdigit():
        return int(rest[1:])
    return {"http": 80, "https": 443}.get(scheme)


def _device_label(user_agent: str) -> str:
    """A short, human name for a browser from its User-Agent (for the device list)."""
    ua = user_agent.lower()
    browser = next(
        (
            n
            for k, n in (
                ("edg/", "Edge"),
                ("firefox/", "Firefox"),
                ("chrome/", "Chrome"),
                ("safari/", "Safari"),
            )
            if k in ua
        ),
        "Browser",
    )
    system = next(
        (
            n
            for k, n in (
                ("windows", "Windows"),
                ("android", "Android"),
                ("iphone", "iPhone"),
                ("ipad", "iPad"),
                ("mac os", "macOS"),
                ("linux", "Linux"),
            )
            if k in ua
        ),
        "",
    )
    return f"{browser} on {system}" if system else browser


def _page(title: str, body: str, status: int) -> HTMLResponse:
    """A small friendly page (for a person who opened a link), in the app's colours."""
    html = (
        "<!doctype html><html lang=en><meta charset=utf-8>"
        "<meta name=viewport content='width=device-width,initial-scale=1'>"
        f"<title>{title}</title>"
        "<style>body{font:16px/1.5 system-ui,sans-serif;margin:0;min-height:100vh;display:grid;"
        "place-items:center;background:#f6f5f2;color:#1d1d1b}main{max-width:32rem;margin:1rem;"
        "padding:1.5rem;background:#fff;border:1px solid #d9d6cf;border-radius:12px}"
        "h1{font-size:1.25rem;margin:0 0 .5rem}code{background:#eee;padding:.1rem .35rem;"
        "border-radius:4px}a{color:#0b5cad}@media(prefers-color-scheme:dark){body{background:#161614;"
        "color:#eceae4}main{background:#1f1f1c;border-color:#3a3a35}code{background:#2b2b27}"
        f"a{{color:#7db4f0}}}}</style><main><h1>{title}</h1>{body}</main></html>"
    )
    return HTMLResponse(html, status_code=status)


def _https(request: Request) -> bool:
    """Reached over HTTPS: directly, or through a proxy on this machine that says so."""
    if request.url.scheme == "https":
        return True
    peer = request.client.host if request.client else None
    return is_loopback(peer) and request.headers.get("x-forwarded-proto", "").lower() == "https"


def _wants_json(request: Request) -> bool:
    accept = request.headers.get("accept", "")
    return "application/json" in accept and "text/html" not in accept


def _is_ip(host: str) -> bool:
    try:
        ipaddress.ip_address(host.strip("[]"))
    except ValueError:
        return False
    return True


# Same-origin only: the app, its assets, fonts and images; Mermaid/KaTeX chunks are same-origin.
CSP = (
    "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; "
    "img-src 'self' data: blob:; font-src 'self' data:; connect-src 'self'; "
    "worker-src 'self'; manifest-src 'self'; object-src 'none'; base-uri 'self'; "
    "form-action 'self'; frame-ancestors 'none'"
)
PROTECTED_PAGES = ("/docs", "/redoc", "/openapi.json")


def allowed_hosts(settings: Settings) -> set[str]:
    hosts = set(LOCAL_HOSTS) | {h.lower() for h in settings.allowed_hosts}
    if settings.host not in ("0.0.0.0", "::"):  # noqa: S104 - comparing, not binding
        hosts.add(settings.host.lower())
    return hosts


def cookie_name(ws: Workspace) -> str:
    return f"{DEVICE_COOKIE}_{ws.install_id}"


def install(app: FastAPI, settings: Settings) -> None:
    """Register the guard as an HTTP middleware on the app (see create_app).

    ``settings`` are the server's (address, port, pairing on or off). Tokens, cookies and paired
    browsers belong to the workspace of the request."""
    hosts = allowed_hosts(settings)
    dev_origins = {o.rstrip("/") for o in settings.trusted_origins}
    network_bind = not bound_to_loopback(settings)
    bad_pairs: dict[str, list[float]] = {}  # per client: recent wrong pairing codes (a brake)

    def secure(response: Response, path: str) -> Response:
        if not path.startswith("/api/") and not path.startswith(PROTECTED_PAGES):
            response.headers.setdefault("Content-Security-Policy", CSP)
        response.headers.setdefault("X-Content-Type-Options", "nosniff")
        # the microphone for the app's own pages only (speaking); no camera, no location
        response.headers.setdefault(
            "Permissions-Policy", "microphone=(self), camera=(), geolocation=()"
        )
        response.headers.setdefault("X-Frame-Options", "DENY")
        response.headers.setdefault("Referrer-Policy", "no-referrer")
        return response

    def device_key(request: Request) -> str:
        """This install's device key from the request: only a cookie made by THIS install counts
        (``ppos_device_<id>=<id>.<key>``); a cookie of another copy on another port is ignored.
        The unscoped ``ppos_device`` cookie of earlier versions is NOT accepted on API calls (it
        goes to every port of this host); loading the app page swaps it for this install's own
        cookie (see ``guard``), so a browser paired long ago stays signed in."""
        ws = current_workspace(request)
        raw = request.cookies.get(cookie_name(ws), "")
        prefix, _, key = raw.partition(".")
        return key if raw and prefix == ws.install_id else ""

    def give_cookie(response: Response, request: Request, key: str) -> None:
        ws = current_workspace(request)
        response.set_cookie(
            cookie_name(ws),
            f"{ws.install_id}.{key}",
            max_age=DEVICE_COOKIE_MAX_AGE,
            httponly=True,
            samesite="strict",
            secure=_https(request),
            path="/",
        )

    def host_ok(host: str) -> bool:
        return host in hosts or (network_bind and _is_ip(host))

    def origin_ok(origin: str, host_header: str) -> bool:
        """The page that sent this request is served by THIS server: same host and port.

        Another port on localhost is another site; `null` and unknown schemes are refused."""
        if origin.rstrip("/") in dev_origins:
            return True
        parsed = urlparse(origin)
        if parsed.scheme not in ("http", "https") or not parsed.netloc:
            return False
        if not host_ok(_hostname(parsed.netloc)):
            return False
        o_port = _port_of(parsed.netloc, parsed.scheme)
        own = {settings.port, _port_of(host_header, parsed.scheme)}
        return o_port in own

    def _deny(code: str, detail: str) -> JSONResponse:
        return JSONResponse({"detail": detail, "code": code}, status_code=401)

    def signed_ok(request: Request, row: dict[str, object]) -> bool:
        """A GET whose URL was signed for this device (and path) a moment ago: for pictures and
        downloads, which a browser fetches without our header. Needs the device cookie as well."""
        ws = current_workspace(request)
        if request.method not in ("GET", "HEAD"):
            return False
        q = request.query_params
        return ws.devices.verify_signature(
            q.get("_dev", ""), request.scope.get("path", ""), q.get("_exp", ""), q.get("_sig", "")
        ) and q.get("_dev") == ws.devices.row_id(row)

    def strict_same_origin(request: Request) -> bool:
        """The request comes from a page of THIS server: Origin == scheme://Host exactly."""
        origin = request.headers.get("origin", "").rstrip("/").lower()
        host_header = request.headers.get("host", "").strip().lower()
        if not origin or not host_header or not host_ok(_hostname(host_header)):
            return False
        scheme = "https" if _https(request) else "http"
        if request.headers.get("sec-fetch-site", "same-origin") not in ("same-origin", "none"):
            return False
        return origin == f"{scheme}://{host_header}"

    router = APIRouter()

    @router.get("/api/pair/status")
    def pair_status(request: Request) -> dict[str, bool]:
        """What this browser still needs (no secrets): the page decides what to show from it."""
        ws = current_workspace(request)
        if not settings.require_pairing:
            return {"required": False, "paired": False, "bound": False, "can_confirm": False}
        row = ws.devices.lookup(device_key(request))
        bound = bool(row) and ws.devices.bind_ok(row or {}, request.headers.get(BIND_HEADER, ""))
        return {
            "required": True,
            "paired": row is not None,
            "bound": bound,
            "can_confirm": row is not None and not (row or {}).get("bind_hash"),
        }

    @router.post("/api/pair/bind")
    def pair_bind(request: Request) -> Response:
        """One-time migration of a browser paired before bind secrets existed ("Confirm this
        browser"). Only a same-origin browser request, and only for a device with no bind secret.
        After that a new secret needs a new pairing link (`ppos pair`)."""
        ws = current_workspace(request)
        if not settings.require_pairing:
            return JSONResponse({"detail": "pairing is off", "code": "not_needed"}, 409)
        if not strict_same_origin(request):
            return JSONResponse(
                {"detail": "this request must come from the app's own page", "code": "bad_origin"},
                status_code=403,
            )
        key = device_key(request)
        if not ws.devices.check(key):
            return _deny("unauthorized", "this browser is not paired — run `ppos pair`")
        secret = ws.devices.set_bind(key, only_if_unbound=True)
        if secret is None:
            return JSONResponse(
                {
                    "detail": "this browser was confirmed already; to bind it again run "
                    "`ppos pair` and open the new link in it",
                    "code": "already_bound",
                },
                status_code=409,
            )
        return JSONResponse({"secret": secret}, headers={"Cache-Control": "no-store"})

    @router.post("/api/pair/sign")
    async def pair_sign(request: Request) -> Response:
        """Signed, short-lived URLs for pictures and downloads (a header cannot be sent by them)."""
        ws = current_workspace(request)
        row = ws.devices.lookup(device_key(request))
        if row is None or not row.get("bind_hash"):
            return _deny("bind_required", "no pairing secret: this call is for paired browsers")
        try:
            paths = (await request.json())["paths"]
        except (ValueError, KeyError, TypeError):
            return JSONResponse({"detail": 'send {"paths": [...]}'}, status_code=422)
        if not isinstance(paths, list) or len(paths) > 100:
            return JSONResponse({"detail": "send up to 100 paths"}, status_code=422)
        out: list[str] = []
        for raw in paths:
            parsed = urlparse(str(raw)) if isinstance(raw, str) else None
            if not parsed or parsed.scheme or parsed.netloc or not parsed.path.startswith("/api/"):
                return JSONResponse({"detail": "only /api/ paths can be signed"}, 422)
            signed = ws.devices.sign(row, unquote(parsed.path))
            assert signed is not None
            mac, expires = signed
            device = ws.devices.row_id(row)
            extra = urlencode({"_dev": device, "_exp": expires, "_sig": mac})
            out.append(f"{raw}{'&' if parsed.query else '?'}{extra}")
        return JSONResponse({"urls": out, "ttl": SIGNED_URL_TTL})

    app.include_router(router)

    def pair_link(request: Request, path: str, code: str) -> Response:
        """`/?pair=<code>`: pair this browser (or recognise it) and continue on the clean URL."""
        ws = current_workspace(request)
        wants_json = _wants_json(request)
        rest = [(k, v) for k, v in request.query_params.multi_items() if k != "pair"]
        target = path + (f"?{urlencode(rest)}" if rest else "")
        client = request.client.host if request.client else "?"
        already = ws.devices.check(device_key(request))
        if already:
            # This browser is paired: a (new or old) link just takes it to the app. A valid code is
            # still used up, and no second device is created for the same browser. Whoever holds a
            # valid code (the person at the terminal) also gets a NEW bind secret for this device:
            # that is how a browser that lost its secret, or was paired before bind secrets
            # existed, is bound again without a second device.
            if redeem_pairing_code(ws.settings, code):
                bind = ws.devices.set_bind(device_key(request))
                if bind:
                    return Response(
                        status_code=303, headers={"Location": f"{target}#{BIND_FRAGMENT}={bind}"}
                    )
            return Response(status_code=303, headers={"Location": target})
        now = time.monotonic()
        recent = [t for t in bad_pairs.get(client, []) if now - t < 60]
        if len(recent) >= 20:
            bad_pairs[client] = recent
            detail = "too many wrong pairing codes from this computer — wait a minute"
            if wants_json:
                return JSONResponse({"detail": detail}, status_code=429)
            return _page("Too many tries", f"<p>{detail}.</p>", 429)
        if ws.devices.full():  # never sign another browser out to make room
            detail = (
                f"{MAX_DEVICES} browsers are paired already. Sign one out first: "
                "`ppos pair --list`, then `ppos pair --revoke <id>`"
            )
            if wants_json:
                return JSONResponse({"detail": detail}, status_code=409)
            return _page(
                "Too many paired browsers",
                f"<p>{MAX_DEVICES} browsers are paired already. On the computer that runs "
                "Personal OS, run <code>ppos pair --list</code>, sign one out with "
                "<code>ppos pair --revoke ID</code>, then open a new link from "
                "<code>ppos pair</code>.</p>",
                409,
            )
        given = redeem_pairing(ws.settings, code)
        if given is None:
            recent.append(now)
            bad_pairs[client] = recent
            if len(bad_pairs) > 500:  # a flood from many addresses cannot grow this without limit
                for k in [k for k, v in bad_pairs.items() if not v or now - v[-1] >= 60]:
                    del bad_pairs[k]
            if wants_json:
                return JSONResponse(
                    {
                        "detail": "this pairing link is wrong, used up or too old: "
                        "run `ppos pair` for a new one (links last 10 minutes)"
                    },
                    status_code=403,
                )
            return _page(
                "This pairing link no longer works",
                "<p>Pairing links work once and only for 10 minutes. If this browser was paired "
                "before, <a href=/>open Personal OS</a> directly.</p><p>Otherwise, on the computer "
                "that runs Personal OS, run <code>ppos pair</code> and open the new link in this "
                "browser.</p>",
                403,
            )
        try:
            key, bind = ws.devices.register_bound(
                label=given or _device_label(request.headers.get("user-agent", ""))
            )
        except TooManyDevicesError:  # filled up between the check and now
            return _page(
                "Too many paired browsers",
                f"<p>{MAX_DEVICES} browsers are paired now. Sign one out with "
                "<code>ppos pair --list</code> and <code>ppos pair --revoke ID</code>, "
                "then open a new link from <code>ppos pair</code>.</p>",
                409,
            )
        # the bind secret rides in the fragment: browsers never send a fragment to any server
        redirect = Response(
            status_code=303, headers={"Location": f"{target}#{BIND_FRAGMENT}={bind}"}
        )
        give_cookie(redirect, request, key)
        redirect.delete_cookie(
            DEVICE_COOKIE, path="/"
        )  # an older version's unscoped cookie, if this browser still has it
        return redirect

    async def guard(
        request: Request, call_next: Callable[[Request], Awaitable[Response]]
    ) -> Response:
        ws = current_workspace(request)
        if not settings.auth:
            return secure(await call_next(request), request.url.path)
        host = _hostname(request.headers.get("host", ""))
        path = request.url.path
        if not host_ok(host):
            return JSONResponse(
                {"detail": "unknown host — open the app via 127.0.0.1 or localhost"},
                status_code=421,
            )
        if path.startswith("/api/") or path.startswith(PROTECTED_PAGES):
            origin = request.headers.get("origin")
            if (
                origin
                and request.method not in SAFE_METHODS
                and not origin_ok(origin, request.headers.get("host", ""))
            ):
                return JSONResponse({"detail": "cross-site request refused"}, status_code=403)
            # The API token is a cookie only in the no-pairing opt-out. With pairing on it is for
            # scripts (the Authorization header): a cookie could not be revoked by `--revoke`.
            supplied = "" if settings.require_pairing else request.cookies.get(COOKIE, "")
            auth = request.headers.get("authorization", "")
            if auth.lower().startswith("bearer "):
                supplied = auth[7:].strip()
            if supplied and hmac.compare_digest(supplied, ws.api_token):
                return secure(await call_next(request), path)
            row = ws.devices.lookup(device_key(request))
            if row is None and path != "/api/pair/status":
                return _deny(
                    "unauthorized",
                    "not authorised — reload the app, or send the API token "
                    "(opening the pairing URL printed by `ppos serve` sets it)",
                )
            if row is not None and settings.require_pairing and path not in BIND_FREE:
                # A device cookie alone is not enough: it is sent to every port of this host.
                got = request.headers.get(BIND_HEADER, "")
                if got:
                    if not ws.devices.bind_ok(row, got):
                        return _deny(
                            "bind_invalid",
                            "this browser's pairing secret is wrong or out of date — "
                            "run `ppos pair` and open the new link in this browser",
                        )
                elif not signed_ok(request, row):
                    return _deny(
                        "bind_required",
                        "this browser has to confirm itself again — reload the app "
                        "(or run `ppos pair` and open the new link)",
                    )
            return secure(await call_next(request), path)
        if path.startswith("/assets/"):
            return secure(await call_next(request), path)
        if path == "/healthz":  # liveness only: reveals nothing (container health checks)
            return secure(JSONResponse({"status": "ok"}), path)
        # The app's own page. Pairing: the one way to get the cookie from another machine.
        pair = request.query_params.get("pair")
        if pair is not None and request.method == "GET":
            return secure(pair_link(request, path, pair), path)
        response = await call_next(request)
        if settings.require_pairing and COOKIE in request.cookies:
            response.delete_cookie(COOKIE, path="/")  # an older version's token cookie: no key
        if settings.require_pairing and cookie_name(ws) not in request.cookies:
            old = request.cookies.get(DEVICE_COOKIE, "")
            if old and ws.devices.check(
                old
            ):  # paired by an earlier version: move to this install's own cookie
                give_cookie(response, request, old)
                # ... and drop the old one: it goes to every port on this host
                response.delete_cookie(DEVICE_COOKIE, path="/")
        elif settings.require_pairing and DEVICE_COOKIE in request.cookies:
            response.delete_cookie(DEVICE_COOKIE, path="/")  # left over next to the new cookie
        peer = request.client.host if request.client else None
        if (
            not network_bind
            and not settings.require_pairing
            and is_loopback(peer)
            and host in LOCAL_HOSTS
        ):
            # The explicit opt-out of pairing (PPOS_REQUIRE_PAIRING=false): same machine, a
            # loopback-only server and a loopback name in the Host header (a reverse proxy that
            # forwards a remote client sends its own name): the page gets its token as a cookie
            # that other sites cannot read.
            response.set_cookie(COOKIE, ws.api_token, httponly=True, samesite="strict", path="/")
        return secure(response, path)

    app.middleware("http")(guard)
