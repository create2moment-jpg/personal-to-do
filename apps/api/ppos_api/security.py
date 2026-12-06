"""Local access protection (threat model T3-T5).

- A per-install secret token guards every /api call (and /docs). Scripts send
  ``Authorization: Bearer <token>``.
- The app's own page gets the token as an HttpOnly, SameSite=Strict cookie
  only when BOTH the server is bound to a loopback address AND the request
  comes from a loopback peer (``request.client.host``, never the Host header).
  Everyone else (another machine, any request when the server is bound to 0.0.0.0,
  or any request when ``PPOS_REQUIRE_PAIRING=true``) must open the pairing URL
  ``/?pair=<token>`` that ``ppos serve`` prints; it sets the cookie and redirects to a clean URL.
- The Host header must name this machine (loopback, a configured name or, on a
  network bind, an IP address): this defeats DNS-rebinding attacks.
- State-changing requests from a foreign Origin are refused (CSRF).
- Every response carries a strict Content-Security-Policy, nosniff and
  frame-ancestors 'none'.
"""

from __future__ import annotations

import hmac
import ipaddress
from collections.abc import Awaitable, Callable
from urllib.parse import urlencode, urlparse

from fastapi import FastAPI, Request, Response
from fastapi.responses import JSONResponse

from ppos.infrastructure.api_token import load_or_create_token, token_path
from ppos.infrastructure.config import Settings

__all__ = [
    "COOKIE",
    "install",
    "is_loopback",
    "load_or_create_token",
    "pairing_url",
    "token_path",
]

COOKIE = "ppos_token"
LOCAL_HOSTS = {"127.0.0.1", "localhost", "::1"}
SAFE_METHODS = {"GET", "HEAD", "OPTIONS"}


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


def pairing_url(host: str, port: int, token: str) -> str:
    shown = "127.0.0.1" if host in ("0.0.0.0", "::", "") else host  # noqa: S104
    return f"http://{shown}:{port}/?{urlencode({'pair': token})}"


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

    def secure(response: Response, path: str) -> Response:
        if not path.startswith("/api/") and not path.startswith(PROTECTED_PAGES):
            response.headers.setdefault("Content-Security-Policy", CSP)
        response.headers.setdefault("X-Content-Type-Options", "nosniff")
        response.headers.setdefault("X-Frame-Options", "DENY")
        response.headers.setdefault("Referrer-Policy", "no-referrer")
        return response

    def host_ok(host: str) -> bool:
        return host in hosts or (network_bind and _is_ip(host))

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
            if origin and request.method not in SAFE_METHODS:
                o_host = _hostname(urlparse(origin).netloc)
                if not host_ok(o_host) and origin.rstrip("/") not in dev_origins:
                    return JSONResponse({"detail": "cross-site request refused"}, status_code=403)
            supplied = request.cookies.get(COOKIE, "")
            auth = request.headers.get("authorization", "")
            if auth.lower().startswith("bearer "):
                supplied = auth[7:].strip()
            if not supplied or not hmac.compare_digest(supplied, token):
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
        # The app's own page. Pairing: the one way to get the cookie from another machine.
        pair = request.query_params.get("pair")
        if pair is not None and request.method == "GET":
            if not hmac.compare_digest(pair, token):
                return secure(JSONResponse({"detail": "wrong pairing code"}, status_code=403), path)
            rest = [(k, v) for k, v in request.query_params.multi_items() if k != "pair"]
            target = path + (f"?{urlencode(rest)}" if rest else "")
            redirect = Response(status_code=303, headers={"Location": target})
            redirect.set_cookie(COOKIE, token, httponly=True, samesite="strict", path="/")
            return secure(redirect, path)
        response = await call_next(request)
        peer = request.client.host if request.client else None
        if not network_bind and not settings.require_pairing and is_loopback(peer):
            # Same machine, loopback-only server: hand the page its token as a cookie that
            # other sites cannot read or send. Never to other machines or other bind modes.
            response.set_cookie(COOKIE, token, httponly=True, samesite="strict", path="/")
        return secure(response, path)

    app.middleware("http")(guard)
