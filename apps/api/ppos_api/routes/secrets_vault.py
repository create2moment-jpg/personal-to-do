"""Vault for passwords and keys. The rules are docs/specs/vault.md, section 7; each has a test.

``VaultGate`` answers before anything is read or parsed: who may call at all, the vault session, the
size. Every route is a plain ``def``: it runs in a worker thread, so a slow one never stops the app.
Nothing the caller sent may come back in an answer, an address or the log.
"""

from __future__ import annotations

import logging
from typing import Annotated, Any, Literal

from fastapi import APIRouter, Depends, FastAPI, Header, HTTPException, Request, status
from fastapi.exception_handlers import request_validation_exception_handler
from fastapi.exceptions import RequestValidationError
from fastapi.responses import JSONResponse, Response
from pydantic import BaseModel, ConfigDict, Field
from starlette.datastructures import Headers, MutableHeaders
from starlette.types import ASGIApp, Message, Receive, Scope, Send

from ppos.application.ports import VaultVersion
from ppos.domain import secret_generator as generator
from ppos.domain import secrets_vault as v
from ppos.infrastructure.config import Settings
from ppos.shared.errors import LockedError, ValidationError
from ppos_api.deps import ContainerDep, current_workspace
from ppos_api.security import BIND_HEADER, LOCAL_HOSTS, SAFE_METHODS, is_loopback

log = logging.getLogger("ppos.api")

PREFIX = "/api/secrets-vault"
SESSION_HEADER = "x-ppos-vault"
WITHOUT_SESSION = tuple(f"{PREFIX}/{name}" for name in ("status", "create", "unlock"))
MAX_BODY = 16 * 1024 * 1024
_APPROVED = "ppos_vault_approved"
_PROXY_HEADERS = ("forwarded", "via", "x-forwarded-for", "x-forwarded-host", "x-real-ip")


def _is_vault(scope: Scope) -> bool:
    path = scope.get("path", "")
    return bool(scope["type"] == "http" and (path == PREFIX or path.startswith(PREFIX + "/")))


# -------------------------------------------------------------------------- the gate
def switched_off(settings: Settings) -> str | None:
    """Why this install does not offer the vault: something weakens what guards the API."""
    if not settings.auth:
        return "PPOS_AUTH is off"
    if not settings.require_pairing:
        return "PPOS_REQUIRE_PAIRING is off"
    if not is_loopback(settings.host):
        return "the app is reachable from the network"
    if settings.dev:
        return "PPOS_DEV is on"
    if settings.cors_origins:
        return "PPOS_CORS_ORIGINS is set"
    return None


def _not_from_the_page(scope: Scope, headers: Headers) -> str | None:
    """The app's own page, in a paired browser on this computer, without anything in between."""
    if "authorization" in headers:
        return "the vault is not available with the API token"
    if not headers.get(BIND_HEADER):  # a signed URL, for example
        return "the vault opens only in a paired browser"
    host = headers.get("host", "").strip().lower()
    name = host[1 : host.index("]")] if host.startswith("[") and "]" in host else host
    name = name if name.count(":") != 1 else name.rsplit(":", 1)[0]
    peer = (scope.get("client") or ("",))[0]
    if (
        name not in LOCAL_HOSTS
        or not is_loopback(peer)
        or any(h in headers for h in _PROXY_HEADERS)
    ):
        return "the vault is available only directly on this computer"
    if headers.get("sec-fetch-site", "same-origin") not in ("same-origin", "none"):
        return "cross-site request refused"
    if scope["method"] not in SAFE_METHODS:
        origin = headers.get("origin", "").lower()
        if origin != f"{scope.get('scheme', 'http')}://{host}":
            return "a change must come from the app's own page"
    return None


class VaultGate:
    """Innermost: runs after the app's own guard (host, pairing, bind secret)."""

    def __init__(self, app: ASGIApp, settings: Settings) -> None:
        self.app = app
        self.settings = settings

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        if not _is_vault(scope):
            await self.app(scope, receive, send)
            return
        headers = Headers(scope=scope)
        off = switched_off(self.settings)
        refused = (
            f"the vault is switched off because {off}"
            if off
            else _not_from_the_page(scope, headers)
        )
        if refused:
            await _answer(403, "VaultNotAvailable", refused)(scope, receive, send)
            return
        if scope["path"] not in WITHOUT_SESSION:
            vault = current_workspace(Request(scope)).container.secrets_vault
            try:
                vault.check_window(headers.get(SESSION_HEADER))
            except LockedError as exc:
                await _answer(423, "LockedError", str(exc))(scope, receive, send)
                return
        body = await _read_body(headers, receive)
        if body is None:
            await _answer(413, "TooLarge", "that is too much for one request")(scope, receive, send)
            return
        scope[_APPROVED] = True
        started = False
        sent = False

        async def replay() -> Message:
            nonlocal sent
            if sent:
                return await receive()  # waits for the disconnect
            sent = True
            return {"type": "http.request", "body": body, "more_body": False}

        async def watch(message: Message) -> None:
            nonlocal started
            started = True
            await send(message)

        try:
            await self.app(scope, replay, watch)
        except Exception as exc:  # its text or traceback could hold what was sent
            log.error("a vault request failed: %s", type(exc).__name__)
            if not started:
                answer = _answer(500, "InternalError", "that did not work: try again")
                await answer(scope, receive, send)


async def _read_body(headers: Headers, receive: Receive) -> bytes | None:
    """The whole body, or None when it is larger than ``MAX_BODY`` (whatever its length says)."""
    length = headers.get("content-length", "0")
    if not length.isascii() or not length.isdigit() or len(length) > 12 or int(length) > MAX_BODY:
        return None
    body = bytearray()
    while True:
        message = await receive()
        if message["type"] != "http.request":
            return bytes(body)
        body += message.get("body", b"")
        if len(body) > MAX_BODY:
            return None
        if not message.get("more_body", False):
            return bytes(body)


class NoStore:
    """Outermost: ``Cache-Control: no-store`` on every answer under the prefix, refusals too."""

    def __init__(self, app: ASGIApp) -> None:
        self.app = app

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        async def marked(message: Message) -> None:
            if message["type"] == "http.response.start":
                MutableHeaders(scope=message)["Cache-Control"] = "no-store"
            await send(message)

        await self.app(scope, receive, marked if _is_vault(scope) else send)


def _answer(code: int, error: str, detail: str, **more: Any) -> JSONResponse:
    headers = {"Retry-After": "1"} if error == "VaultBusyError" else None
    return JSONResponse({"detail": detail, "error": error, **more}, code, headers)


def install(app: FastAPI, settings: Settings) -> None:
    """Call right after the app is made: the first middleware added is the innermost."""
    app.add_middleware(VaultGate, settings=settings)

    @app.exception_handler(RequestValidationError)
    async def _invalid(request: Request, exc: RequestValidationError) -> Response:
        if not _is_vault(request.scope):
            return await request_validation_exception_handler(request, exc)
        # FastAPI's own answer repeats the rejected value and the names that were sent
        return _answer(422, "InvalidRequest", "the request is not in the expected form")

    @app.exception_handler(v.VaultConflictError)
    async def _conflict(_: Request, exc: v.VaultConflictError) -> Response:
        return _answer(409, "VaultConflictError", str(exc), revision=exc.revision)

    @app.exception_handler(v.VaultBusyError)
    async def _busy(_: Request, exc: v.VaultBusyError) -> Response:
        return _answer(429, "VaultBusyError", str(exc))

    @app.exception_handler(v.VaultFileError)
    async def _file(_: Request, exc: v.VaultFileError) -> Response:
        return _answer(503, "VaultFileError", str(exc))


def _approved(request: Request) -> None:
    """Belt and braces: a route reached without the gate answers nothing."""
    if not request.scope.get(_APPROVED):
        raise HTTPException(status.HTTP_403_FORBIDDEN, "the vault is not available")


router = APIRouter(prefix=PREFIX, tags=["secrets vault"], dependencies=[Depends(_approved)])
Window = Annotated[str | None, Header(alias=SESSION_HEADER)]


# ---------------------------------------------------------------------- what comes in
class _In(BaseModel):
    model_config = ConfigDict(extra="forbid", hide_input_in_errors=True)

    def __repr_args__(self) -> list[tuple[str | None, Any]]:
        return []  # never show a value, wherever this is printed


Passphrase = Annotated[str, Field(max_length=v.MAX_PASSPHRASE)]
Id = Annotated[str, Field(max_length=64)]


class CreateIn(_In):
    passphrase: Passphrase | None = None
    suggest: bool = False


class UnlockIn(_In):
    passphrase: Passphrase
    version: Annotated[str, Field(max_length=200)] | None = None


class PassphraseIn(_In):
    current: Passphrase
    new: Passphrase


class IdleIn(_In):
    minutes: int


class IdIn(_In):
    id: Id


class RevisionIn(IdIn):
    base_revision: int


class FieldIn(_In):
    id: Id
    name: str
    value: str | None = None  # None in an update: keep the value it has
    hidden: bool = True


class EntryIn(IdIn):
    """The window makes the id, so repeating a create whose answer was lost adds nothing."""

    kind: v.EntryKind
    title: str
    username: str = ""
    secret: str = ""
    url: str = ""
    notes: str = ""
    fields: list[FieldIn] = []


class ChangesIn(RevisionIn):
    """Left out or null: keep. A window need not know a hidden value to edit the rest."""

    title: str | None = None
    username: str | None = None
    secret: str | None = None
    url: str | None = None
    notes: str | None = None
    fields: list[FieldIn] | None = None


class RevealIn(IdIn):
    what: Annotated[str, Field(max_length=80)]  # secret | notes | field:<id>
    revision: int | None = None


class GenerateIn(_In):
    kind: Literal["words", "password"] = "words"
    words: int = 6
    separator: Annotated[str, Field(max_length=1)] = "-"
    length: int = 20
    groups: Annotated[list[str], Field(max_length=4)] = list(generator.GROUPS)
    avoid_look_alikes: bool = False


# ---------------------------------------------------------------------- what goes out
def _summary(e: v.EntrySummary) -> dict[str, Any]:
    return {
        "id": e.id, "kind": e.kind.value, "revision": e.revision, "created_at": e.created_at,
        "updated_at": e.updated_at, "deleted_at": e.deleted_at, "title": e.title,
        "username": e.username, "url": e.url, "has_secret": e.has_secret, "has_notes": e.has_notes,
    }  # fmt: skip


def _detail(e: v.EntryDetail) -> dict[str, Any]:
    fields = [{"id": f.id, "name": f.name, "hidden": f.hidden, "value": f.value} for f in e.fields]
    old = [{"revision": revision, "replaced_at": at} for revision, at in e.old]
    return {**_summary(e.summary), "fields": fields, "old": old}


def _version(x: VaultVersion) -> dict[str, Any]:
    return {
        "name": x.name, "number": x.number, "saved_at": x.saved_at, "size": x.size,
        "readable": x.readable, "intact": x.intact, "saved_here": x.saved_here,
        "current": x.current,
    }  # fmt: skip


def _status(c: ContainerDep, window: str | None) -> dict[str, Any]:
    st = c.secrets_vault.status(window)
    return {
        "state": st.state, "this_window": st.this_window, "seconds_left": st.seconds_left,
        "idle_minutes": st.idle_minutes, "idle_choices": list(v.IDLE_CHOICES),
        "revision": st.revision, "weak": st.weak, "versions": [_version(x) for x in st.versions],
    }  # fmt: skip


# --------------------------------------------------------------------- open and close
@router.get("/status")
def vault_status(c: ContainerDep, window: Window = None) -> dict[str, Any]:
    """Does not extend the idle time."""
    return _status(c, window)


@router.post("/create")
def create(body: CreateIn, c: ContainerDep, response: Response) -> dict[str, Any]:
    """``suggest``: only propose random words (there is no session yet to call ``/generate``)."""
    if body.suggest:
        return {"suggested": c.secrets_vault.suggest()}
    if body.passphrase is None:
        raise ValidationError("choose a passphrase")
    with c.secrets_vault.one_call():
        session = c.secrets_vault.create(body.passphrase)
    response.status_code = status.HTTP_201_CREATED
    return {"session": session, **_status(c, session)}


@router.post("/unlock")
def unlock(body: UnlockIn, c: ContainerDep, window: Window = None) -> dict[str, Any]:
    with c.secrets_vault.one_call():
        session = c.secrets_vault.unlock(body.passphrase, body.version, window)
    return {"session": session, **_status(c, session)}


@router.post("/lock")
def lock(c: ContainerDep) -> dict[str, Any]:
    """For every window, also while something is being saved."""
    c.secrets_vault.lock()
    return _status(c, None)


@router.post("/passphrase")
def change_passphrase(body: PassphraseIn, c: ContainerDep) -> dict[str, Any]:
    """``session`` null: changed, but locked in the meantime. An error: not changed."""
    with c.secrets_vault.one_call():
        session = c.secrets_vault.change_passphrase(body.current, body.new)
    return {"changed": True, "session": session, **_status(c, session)}


@router.post("/idle")
def set_idle(body: IdleIn, c: ContainerDep, window: Window = None) -> dict[str, Any]:
    with c.secrets_vault.one_call():
        c.secrets_vault.set_idle_minutes(body.minutes)
    return _status(c, window)


@router.get("/versions")
def versions(c: ContainerDep) -> dict[str, Any]:
    found = c.secrets_vault.versions()
    return {"versions": [_version(x) for x in found], "total_size": sum(x.size for x in found)}


# --------------------------------------------------------------------------- entries
@router.get("/entries")
def entries(c: ContainerDep) -> dict[str, Any]:
    return {"entries": [_summary(e) for e in c.secrets_vault.entries()]}


@router.get("/entries/deleted")
def deleted_entries(c: ContainerDep) -> dict[str, Any]:
    return {"entries": [_summary(e) for e in c.secrets_vault.entries(deleted=True)]}


@router.post("/entries/read")
def read(body: IdIn, c: ContainerDep) -> dict[str, Any]:
    return _detail(c.secrets_vault.entry(body.id))


@router.post("/entries/reveal")
def reveal(body: RevealIn, c: ContainerDep) -> dict[str, str]:
    return {"value": c.secrets_vault.reveal(body.id, body.what, body.revision)}


@router.post("/entries/create", status_code=status.HTTP_201_CREATED)
def add(body: EntryIn, c: ContainerDep) -> dict[str, Any]:
    fields = tuple(v.CustomField(f.id, f.name, f.value or "", f.hidden) for f in body.fields)
    content = v.Content(body.title, body.username, body.secret, body.url, body.notes, fields)
    with c.secrets_vault.one_call():
        return _detail(c.secrets_vault.add(body.id, body.kind, content))


@router.post("/entries/update")
def update(body: ChangesIn, c: ContainerDep) -> dict[str, Any]:
    fields = (
        None
        if body.fields is None
        else tuple(v.FieldChange(f.id, f.name, f.value, f.hidden) for f in body.fields)
    )
    changes = v.Changes(body.title, body.username, body.secret, body.url, body.notes, fields)
    with c.secrets_vault.one_call():
        return _detail(c.secrets_vault.update(body.id, body.base_revision, changes))


@router.post("/entries/delete")
def delete(body: RevisionIn, c: ContainerDep) -> dict[str, Any]:
    """To "Recently deleted"."""
    with c.secrets_vault.one_call():
        return _detail(c.secrets_vault.delete(body.id, body.base_revision))


@router.post("/entries/restore")
def restore(body: IdIn, c: ContainerDep) -> dict[str, Any]:
    with c.secrets_vault.one_call():
        return _detail(c.secrets_vault.restore(body.id))


@router.post("/entries/delete-forever")
def delete_forever(body: RevisionIn, c: ContainerDep) -> dict[str, Any]:
    with c.secrets_vault.one_call():
        c.secrets_vault.delete_forever(body.id, body.base_revision)
    return {"deleted": True}


@router.post("/generate")
def generate(body: GenerateIn) -> dict[str, Any]:
    made = (
        generator.random_words(body.words, body.separator)
        if body.kind == "words"
        else generator.random_password(body.length, tuple(body.groups), body.avoid_look_alikes)
    )
    return {"value": made.value, "bits": round(made.bits, 1)}
