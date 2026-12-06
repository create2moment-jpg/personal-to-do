"""Local access protection (threat model T3-T5).

- A per-install secret token guards every /api call (and /docs). Scripts send
  ``Authorization: Bearer <token>``.
- Browsers are signed in by PAIRING (the default, ``PPOS_REQUIRE_PAIRING=true``): ``ppos serve``
  opens the browser with a one-time link ``/?pair=<code>`` (``ppos pair`` prints a new one). A code
  works once and for ten minutes; opening it gives that browser its own device key as a long-lived
  (about a year) HttpOnly, SameSite=Strict cookie and redirects to a clean URL, so other users of
  this computer, and anyone else who can reach the port, get nothing. ``ppos pair --list`` shows the
  paired browsers, ``--revoke <id>`` signs one out, ``--reset`` signs all out.
- Only with the explicit opt-out ``PPOS_REQUIRE_PAIRING=false`` (tests, throw-away setups) is the
  API token handed to the page as a cookie, and then only when the server is bound to loopback AND
  the peer is loopback AND the Host header names a loopback address (``127.0.0.1``, ``localhost``,
  ``[::1]``): a local reverse proxy forwarding a remote client never gets it.
- ``/healthz`` answers ``{"status": "ok"}`` without a token (container health checks); it
  reveals nothing else.
- The Host header must name this machine (loopback, a configured name or, on a
  network bind, an IP address): this defeats DNS-rebinding attacks.
- State-changing requests from a foreign Origin are refused (CSRF): the Origin must be this
  server's own origin, scheme, host AND port; another port on localhost is a foreign site.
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
from urllib.parse import urlencode, urlparse

from fastapi import FastAPI, Request, Response
from fastapi.responses import JSONResponse

from ppos.infrastructure.api_token import load_or_create_token, token_path
from ppos.infrastructure.config import Settings
from ppos.infrastructure.pairing import (
    DEVICE_COOKIE_MAX_AGE,
    Devices,
    redeem_pairing_code,
)

__all__ = [
    "COOKIE",
    "DEVICE_COOKIE",
    "MaskPairingCodes",
    "install",
    "is_loopback",
    "lan_addresses",
    "load_or_create_token",
    "pairing_url",
    "pairing_urls",
    "token_path",
]

COOKIE = "ppos_token"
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


def install(app: FastAPI, settings: Settings, token: str) -> None:
    """Register the guard as an HTTP middleware on the app (see create_app)."""
    hosts = allowed_hosts(settings)
    dev_origins = {o.rstrip("/") for o in settings.cors_origins}
    network_bind = not bound_to_loopback(settings)
    devices = Devices(settings)
    bad_pairs: list[float] = []  # recent failed pairing attempts (a brute-force brake)

    def secure(response: Response, path: str) -> Response:
        if not path.startswith("/api/") and not path.startswith(PROTECTED_PAGES):
            response.headers.setdefault("Content-Security-Policy", CSP)
        response.headers.setdefault("X-Content-Type-Options", "nosniff")
        response.headers.setdefault("X-Frame-Options", "DENY")
        response.headers.setdefault("Referrer-Policy", "no-referrer")
        return response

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

    async def guard(
        request: Request, call_next: Callable[[Request], Awaitable[Response]]
    ) -> Response:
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
            supplied = request.cookies.get(COOKIE, "")
            auth = request.headers.get("authorization", "")
            if auth.lower().startswith("bearer "):
                supplied = auth[7:].strip()
            paired = devices.check(request.cookies.get(DEVICE_COOKIE, ""))
            if not paired and (not supplied or not hmac.compare_digest(supplied, token)):
                return JSONResponse(
                    {
                        "detail": "not authorised — reload the app, or send the API token "
                        "(opening the pairing URL printed by `ppos serve` sets it)"
                    },
                    status_code=401,
                )
            return secure(await call_next(request), path)
        if path.startswith("/assets/"):
            return secure(await call_next(request), path)
        if path == "/healthz":  # liveness only: reveals nothing (container health checks)
            return secure(JSONResponse({"status": "ok"}), path)
        # The app's own page. Pairing: the one way to get the cookie from another machine.
        pair = request.query_params.get("pair")
        if pair is not None and request.method == "GET":
            now = time.monotonic()
            bad_pairs[:] = [t for t in bad_pairs if now - t < 60]
            if len(bad_pairs) >= 20:
                return secure(
                    JSONResponse(
                        {"detail": "too many wrong pairing codes — wait a minute"}, status_code=429
                    ),
                    path,
                )
            if not redeem_pairing_code(settings, pair):
                bad_pairs.append(now)
                return secure(
                    JSONResponse(
                        {
                            "detail": "this pairing link is wrong, used up or too old: "
                            "run `ppos pair` for a new one (links last 10 minutes)"
                        },
                        status_code=403,
                    ),
                    path,
                )
            rest = [(k, v) for k, v in request.query_params.multi_items() if k != "pair"]
            target = path + (f"?{urlencode(rest)}" if rest else "")
            redirect = Response(status_code=303, headers={"Location": target})
            redirect.set_cookie(
                DEVICE_COOKIE,
                devices.register(label=_device_label(request.headers.get("user-agent", ""))),
                max_age=DEVICE_COOKIE_MAX_AGE,
                httponly=True,
                samesite="strict",
                path="/",
            )
            return secure(redirect, path)
        response = await call_next(request)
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
            response.set_cookie(COOKIE, token, httponly=True, samesite="strict", path="/")
        return secure(response, path)

    app.middleware("http")(guard)
