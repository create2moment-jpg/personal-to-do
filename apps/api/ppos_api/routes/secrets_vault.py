"""Vault for passwords and keys. The rules are docs/specs/vault.md, section 7; each has a test.

``VaultGate`` answers before anything is read or parsed: who may call at all, the vault session, the
size. Every route is a plain ``def``: it runs in a worker thread, so a slow one never stops the app.
Nothing the caller sent may come back in an answer, an address or the log.
"""

from __future__ import annotations

import logging
import re
from dataclasses import replace
from typing import Annotated, Any, Literal

from fastapi import APIRouter, Depends, FastAPI, HTTPException, Request, status
from fastapi.responses import JSONResponse, Response
from pydantic import BaseModel, ConfigDict, Field
from starlette.datastructures import Headers, MutableHeaders
from starlette.types import ASGIApp, Message, Receive, Scope, Send

from ppos.application.ports import VaultVersion
from ppos.application.secrets_vault import Window
from ppos.application.vault_recovery import Done
from ppos.application.vault_sync import SyncStatus
from ppos.domain import secret_generator as generator
from ppos.domain import secrets_vault as v
from ppos.domain import vault_recovery as r
from ppos.domain.vault_sync import NOTICES, OWN, OWN_WARNING, REASONS, VaultSyncError
from ppos.infrastructure.config import Settings
from ppos.shared.errors import LockedError, ValidationError
from ppos_api.deps import ContainerDep, current_workspace
from ppos_api.security import BIND_HEADER, LOCAL_HOSTS, SAFE_METHODS, cookie_name, is_loopback

log = logging.getLogger("ppos.api")

PREFIX = "/api/secrets-vault"
SESSION_HEADER = "x-ppos-vault"
_FREE = (
    "status", "create", "unlock", "lock", "recovery/questions", "recovery/reset", "sync/start-from",
)  # fmt: skip
WITHOUT_SESSION = tuple(f"{PREFIX}/{name}" for name in _FREE)
MAX_BODY = 16 * 1024 * 1024
_WINDOW = "ppos_vault_window"
# What reverse proxies and tunnels add. One that adds nothing (or an SSH port forward) cannot be
# told from a browser on this computer: docs/specs/vault.md, section 1.
_PROXY_HEADERS = re.compile(
    r"via|forwarded(-.*)?|x-forwarded(-.*)?|x-original-.*|x-envoy-.*|x-amzn-.*|x-azure-.*|x-scheme"
    r"|cf-.*|cdn-.*|fly-.*|fastly-.*|tailscale-.*|proxy-.*|x-real-ip|true-client-ip|x-client-ip"
    r"|x-cluster-client-ip|x-proxyuser-ip|x-appengine-user-ip"
)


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
        or any(_PROXY_HEADERS.fullmatch(h.lower()) for h in headers)
    ):
        return "the vault is available only directly on this computer"
    if scope.get("query_string"):  # addresses end up in logs and in the browser's history
        return "the vault takes nothing in the address"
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
        scope[_WINDOW] = window = _window(Request(scope))
        if scope["path"] not in WITHOUT_SESSION:  # the service asks again when it takes the data
            vault = current_workspace(Request(scope)).container.secrets_vault
            try:
                vault.check_window(window)
            except LockedError as exc:
                await _answer(423, "LockedError", str(exc))(scope, receive, send)
                return
        body = await _read_body(headers, receive)
        if body is None:
            await _answer(413, "TooLarge", "that is too much for one request")(scope, receive, send)
            return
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
    headers = {"Retry-After": str(more["retry_after"])} if "retry_after" in more else None
    return JSONResponse({"detail": detail, "error": error, **more}, code, headers)


def refused_request(request: Request) -> Response | None:
    """The answer to a vault request in the wrong form, None for every other address. An app has one
    handler for these (main.py), so it asks here first: FastAPI's own answer repeats the rejected
    value and the names that were sent."""
    if not _is_vault(request.scope):
        return None
    return _answer(422, "InvalidRequest", "the request is not in the expected form")


def install(app: FastAPI, settings: Settings) -> None:
    """Call right after the app is made: the first middleware added is the innermost."""
    app.add_middleware(VaultGate, settings=settings)

    @app.exception_handler(v.VaultConflictError)
    async def _conflict(_: Request, exc: v.VaultConflictError) -> Response:
        return _answer(409, "VaultConflictError", str(exc), revision=exc.revision)

    @app.exception_handler(v.VaultBusyError)
    async def _busy(_: Request, exc: v.VaultBusyError) -> Response:
        return _answer(429, "VaultBusyError", str(exc), retry_after=1)

    @app.exception_handler(v.VaultWaitError)
    async def _wait(_: Request, exc: v.VaultWaitError) -> Response:
        return _answer(429, "TooManyAttemptsError", str(exc), retry_after=exc.seconds)

    @app.exception_handler(v.VaultCostlyError)
    async def _costly(_: Request, exc: v.VaultCostlyError) -> Response:
        return _answer(422, "VaultCostlyError", str(exc), needs_mb=exc.needs_mb)

    @app.exception_handler(VaultSyncError)
    async def _sync(_: Request, exc: VaultSyncError) -> Response:
        return _answer(502, "VaultSyncError", REASONS[exc.reason], reason=exc.reason)

    @app.exception_handler(v.VaultFileError)
    async def _file(_: Request, exc: v.VaultFileError) -> Response:
        return _answer(503, "VaultFileError", str(exc))


def _window(request: Request) -> Window:
    """The token this window sent, and the paired browser (its own cookie, checked by the guard)."""
    cookie = request.cookies.get(cookie_name(current_workspace(request)), "")
    return Window(request.headers.get(SESSION_HEADER), cookie)


def _approved(request: Request) -> Window:
    """Belt and braces: a route reached without the gate answers nothing."""
    window = request.scope.get(_WINDOW)
    if not isinstance(window, Window):
        raise HTTPException(status.HTTP_403_FORBIDDEN, "the vault is not available")
    return window


router = APIRouter(prefix=PREFIX, tags=["secrets vault"], dependencies=[Depends(_approved)])
WindowDep = Annotated[Window, Depends(_approved)]


def shown_path(path: str) -> str:
    """For logs: a vault address as it is only when it is one of ours, without a query."""
    if path != PREFIX and not path.startswith((PREFIX + "/", PREFIX + "?")):
        return path
    known = {getattr(route, "path", "") for route in router.routes}
    return path if path in known else f"{PREFIX}/***"


class MaskVaultRequests(logging.Filter):
    """The server's access log prints the whole request line."""

    def filter(self, record: logging.LogRecord) -> bool:
        if isinstance(record.args, tuple):
            record.args = tuple(shown_path(a) if isinstance(a, str) else a for a in record.args)
        return True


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
    open_anyway: bool = False  # after a VaultCostlyError, when the person said so


class PassphraseIn(_In):
    current: Passphrase
    new: Passphrase
    own_passphrase_ok: bool = False  # after an OwnPassphraseError, when the person said so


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


Address = Annotated[str, Field(max_length=2000)]


class AddressIn(_In):
    address: Address


class ConnectIn(AddressIn):
    understood: bool = False  # the person confirmed the warnings of ``/sync/test``
    own_passphrase_ok: bool = False  # and, separately, a passphrase he made up


class StartFromIn(AddressIn):
    understood: bool = False
    passphrase: Passphrase
    open_anyway: bool = False


class PauseIn(_In):
    paused: bool


class TheirsIn(_In):
    passphrase: Passphrase
    open_anyway: bool = False


class SheetIn(_In):
    passphrase: Passphrase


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
    what: Annotated[
        str, Field(max_length=80)
    ]  # secret | notes | field:<id> | title | username | url
    revision: int | None = None


class QuestionIn(_In):
    question: Annotated[str, Field(max_length=1000)]
    answer: Annotated[str, Field(max_length=1000)]


class BeginRecoveryIn(_In):
    passphrase: Passphrase
    email: Annotated[str, Field(max_length=1000)]
    questions: Annotated[list[QuestionIn], Field(max_length=10)]


class CodeIn(_In):
    code: Annotated[str, Field(max_length=200)]


class ConfirmIn(CodeIn):
    new_passphrase: Passphrase | None = None  # for "my code may have leaked"
    own_passphrase_ok: bool = False  # as for ``/passphrase``


class RecoveryOffIn(_In):
    passphrase: Passphrase
    new_passphrase: Passphrase | None = None
    own_passphrase_ok: bool = False


class ResetIn(CodeIn):
    answers: Annotated[
        list[Annotated[str, Field(max_length=1000)]],
        Field(min_length=r.QUESTIONS, max_length=r.QUESTIONS),
    ]
    new_passphrase: Passphrase
    version: Annotated[str, Field(max_length=200)] | None = None
    open_anyway: bool = False
    own_passphrase_ok: bool = False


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
    old = [
        {
            "revision": o.revision,
            "replaced_at": o.replaced_at,
            "replaced": [{"what": what, "name": name} for what, name in o.replaced],
        }
        for o in e.old
    ]
    return {**_summary(e.summary), "fields": fields, "old": old}


def _version(x: VaultVersion) -> dict[str, Any]:
    return {
        "name": x.name, "number": x.number, "saved_at": x.saved_at, "size": x.size,
        "readable": x.readable, "intact": x.intact, "saved_here": x.saved_here,
        "current": x.current,
    }  # fmt: skip


def _sync_status(s: SyncStatus) -> dict[str, Any]:
    return {
        "state": s.state, "reason": s.reason, "message": s.message, "kind": s.kind,
        "public": s.public, "last_ok": s.last_ok, "both_changed": list(s.both_changed),
        "notice": NOTICES[s.notice] if s.notice else None,
    }  # fmt: skip


def _status(c: ContainerDep, window: Window) -> dict[str, Any]:
    st = c.secrets_vault.status(window)
    return {
        "state": st.state, "this_window": st.this_window, "seconds_left": st.seconds_left,
        "idle_minutes": st.idle_minutes, "idle_choices": list(v.IDLE_CHOICES),
        "revision": st.revision, "weak": st.weak, "recovery": st.recovery,
        "versions": [_version(x) for x in st.versions],
        "sync": _sync_status(c.vault_sync.status(details=st.this_window)),
    }  # fmt: skip


# --------------------------------------------------------------------- open and close
@router.get("/status")
def vault_status(c: ContainerDep, window: WindowDep) -> dict[str, Any]:
    """Does not extend the idle time."""
    return _status(c, window)


@router.post("/create")
def create(
    body: CreateIn, c: ContainerDep, window: WindowDep, response: Response
) -> dict[str, Any]:
    """``suggest``: only propose random words (there is no session yet to call ``/generate``)."""
    if body.suggest:
        return {"suggested": c.secrets_vault.suggest()}
    if body.passphrase is None:
        raise ValidationError("choose a passphrase")
    with c.secrets_vault.one_call():
        session = c.secrets_vault.create(body.passphrase, window.browser)
    response.status_code = status.HTTP_201_CREATED
    return {"session": session, **_status(c, replace(window, token=session))}


@router.post("/unlock")
def unlock(body: UnlockIn, c: ContainerDep, window: WindowDep) -> dict[str, Any]:
    with c.secrets_vault.one_call():
        session = c.secrets_vault.unlock(
            body.passphrase, body.version, window, anyway=body.open_anyway
        )
    return {"session": session, **_status(c, replace(window, token=session))}


@router.post("/lock")
def lock(c: ContainerDep) -> dict[str, Any]:
    """For every window, also while something is being saved."""
    c.secrets_vault.lock()
    return _status(c, Window())


@router.post("/passphrase")
def change_passphrase(body: PassphraseIn, c: ContainerDep, window: WindowDep) -> dict[str, Any]:
    """``session`` null: changed, but locked in the meantime. An error: not changed."""
    with c.secrets_vault.one_call():
        session = c.secrets_vault.change_passphrase(
            window, body.current, body.new, own_ok=body.own_passphrase_ok
        )
    return {"changed": True, "session": session, **_status(c, replace(window, token=session))}


# ------------------------------------------------ the way back in (spec, section 14)
def _recovery(c: ContainerDep, window: Window) -> dict[str, Any]:
    info = c.vault_recovery.info(window)
    file = info.file
    return {
        "state": info.state, "email": info.email, "email_hint": file.hint if file else "",
        "made_at": file.made_at if file else None,
        "questions": list(file.questions) if file else [], "waiting": info.waiting,
    }  # fmt: skip


@router.get("/recovery")
def recovery(c: ContainerDep, window: WindowDep) -> dict[str, Any]:
    return _recovery(c, window)


@router.get("/recovery/questions")
def recovery_questions(c: ContainerDep, window: WindowDep) -> dict[str, Any]:
    """For somebody who is locked out, so without a session."""
    offer = c.vault_recovery.offer()
    file = offer.file
    return {
        "available": file is not None, "questions": list(file.questions) if file else [],
        "email_hint": file.hint if file else "", "made_at": file.made_at if file else None,
        "from_elsewhere": offer.from_elsewhere,
    }  # fmt: skip


@router.post("/recovery/begin")
def begin_recovery(body: BeginRecoveryIn, c: ContainerDep, window: WindowDep) -> dict[str, Any]:
    """``code`` is shown this once. It counts after ``/recovery/confirm``."""
    setup = r.check_setup(
        body.email,
        tuple(q.question for q in body.questions),
        tuple(q.answer for q in body.questions),
    )
    with c.secrets_vault.one_call():
        code = c.vault_recovery.begin(window, body.passphrase, setup)
    return {"code": code, **_recovery(c, window)}


def _recovery_done(c: ContainerDep, window: Window, done: Done, state: str) -> dict[str, Any]:
    """``session``: use this one from now on (the passphrase changed). It worked, whatever was
    locked in the meantime."""
    try:
        now = _recovery(c, replace(window, token=done.token) if done.passphrase_changed else window)
    except LockedError:
        now = {
            "state": state, "email": "", "email_hint": "", "made_at": None, "questions": [],
            "waiting": False,
        }  # fmt: skip
    return {
        **now, "passphrase_changed": done.passphrase_changed, "session": done.token,
        "old_code_opens": done.old_code_opens,
    }  # fmt: skip


@router.post("/recovery/confirm")
def confirm_recovery(body: ConfirmIn, c: ContainerDep, window: WindowDep) -> dict[str, Any]:
    with c.secrets_vault.one_call():
        done = c.vault_recovery.confirm(
            window, body.code, body.new_passphrase, own_ok=body.own_passphrase_ok
        )
    return _recovery_done(c, window, done, "on")


@router.post("/recovery/off")
def recovery_off(body: RecoveryOffIn, c: ContainerDep, window: WindowDep) -> dict[str, Any]:
    with c.secrets_vault.one_call():
        done = c.vault_recovery.off(
            window, body.passphrase, body.new_passphrase, own_ok=body.own_passphrase_ok
        )
    return _recovery_done(c, window, done, "off")


@router.post("/recovery/reset")
def reset_passphrase(body: ResetIn, c: ContainerDep, window: WindowDep) -> dict[str, Any]:
    """``session`` null: changed, but locked in the meantime. ``code`` null: the old code stays
    valid. An error: nothing was changed."""
    with c.secrets_vault.one_call():
        session, code = c.vault_recovery.reset(
            window, body.code, tuple(body.answers), body.new_passphrase, body.version,
            anyway=body.open_anyway, own_ok=body.own_passphrase_ok,
        )  # fmt: skip
    return {
        "reset": True, "session": session, "code": code,
        **_status(c, replace(window, token=session)),
    }  # fmt: skip


@router.post("/idle")
def set_idle(body: IdleIn, c: ContainerDep, window: WindowDep) -> dict[str, Any]:
    with c.secrets_vault.one_call():
        c.secrets_vault.set_idle_minutes(window, body.minutes)
    return _status(c, window)


@router.get("/versions")
def versions(c: ContainerDep, window: WindowDep) -> dict[str, Any]:
    found = c.secrets_vault.versions(window)
    return {
        "versions": [_version(x) for x in found],
        "total_size": sum(x.size for x in found),
        "file": c.secrets_vault.file_path(window),
    }


# --------------------------------------------------------------------------- entries
@router.get("/entries")
def entries(c: ContainerDep, window: WindowDep) -> dict[str, Any]:
    return {"entries": [_summary(e) for e in c.secrets_vault.entries(window)]}


@router.get("/entries/deleted")
def deleted_entries(c: ContainerDep, window: WindowDep) -> dict[str, Any]:
    return {"entries": [_summary(e) for e in c.secrets_vault.entries(window, deleted=True)]}


@router.post("/entries/read")
def read(body: IdIn, c: ContainerDep, window: WindowDep) -> dict[str, Any]:
    return _detail(c.secrets_vault.entry(window, body.id))


@router.post("/entries/reveal")
def reveal(body: RevealIn, c: ContainerDep, window: WindowDep) -> dict[str, str]:
    return {"value": c.secrets_vault.reveal(window, body.id, body.what, body.revision)}


@router.post("/entries/create", status_code=status.HTTP_201_CREATED)
def add(body: EntryIn, c: ContainerDep, window: WindowDep) -> dict[str, Any]:
    fields = tuple(v.CustomField(f.id, f.name, f.value or "", f.hidden) for f in body.fields)
    content = v.Content(body.title, body.username, body.secret, body.url, body.notes, fields)
    with c.secrets_vault.one_call():
        return _detail(c.secrets_vault.add(window, body.id, body.kind, content))


@router.post("/entries/update")
def update(body: ChangesIn, c: ContainerDep, window: WindowDep) -> dict[str, Any]:
    fields = (
        None
        if body.fields is None
        else tuple(v.FieldChange(f.id, f.name, f.value, f.hidden) for f in body.fields)
    )
    changes = v.Changes(body.title, body.username, body.secret, body.url, body.notes, fields)
    with c.secrets_vault.one_call():
        return _detail(c.secrets_vault.update(window, body.id, body.base_revision, changes))


@router.post("/entries/delete")
def delete(body: RevisionIn, c: ContainerDep, window: WindowDep) -> dict[str, Any]:
    """To "Recently deleted"."""
    with c.secrets_vault.one_call():
        return _detail(c.secrets_vault.delete(window, body.id, body.base_revision))


@router.post("/entries/restore")
def restore(body: IdIn, c: ContainerDep, window: WindowDep) -> dict[str, Any]:
    with c.secrets_vault.one_call():
        return _detail(c.secrets_vault.restore(window, body.id))


@router.post("/entries/delete-forever")
def delete_forever(body: RevisionIn, c: ContainerDep, window: WindowDep) -> dict[str, Any]:
    with c.secrets_vault.one_call():
        c.secrets_vault.delete_forever(window, body.id, body.base_revision)
    return {"deleted": True}


@router.post("/generate")
def generate(body: GenerateIn, c: ContainerDep, window: WindowDep) -> dict[str, Any]:
    c.secrets_vault.check_window(window)
    made = (
        generator.random_words(body.words, body.separator)
        if body.kind == "words"
        else generator.random_password(body.length, tuple(body.groups), body.avoid_look_alikes)
    )
    return {"value": made.value, "bits": round(made.bits, 1)}


# ------------------------------------------------ the copy in a private Git repository
@router.post("/sync/test")
def sync_test(body: AddressIn, c: ContainerDep, window: WindowDep) -> dict[str, Any]:
    """Does the login work, and what is there? Changes nothing. ``warnings``: to be shown before
    ``/sync/connect``."""
    found = c.vault_sync.look(window, body.address)
    return {
        "found": found.found, "same": found.same, "kind": found.kind, "public": found.public,
        "passphrase": found.passphrase,
        "own_warning": OWN_WARNING if found.passphrase == OWN else None,
        "warnings": list(found.warnings),
    }  # fmt: skip


@router.post("/sync/connect")
def sync_connect(body: ConnectIn, c: ContainerDep, window: WindowDep) -> dict[str, Any]:
    """The first run starts in the background: follow it in ``status``."""
    c.vault_sync.connect(
        window, body.address, understood=body.understood, own_ok=body.own_passphrase_ok
    )
    c.vault_sync.run_soon()
    return _status(c, window)


@router.post("/sync/start-from")
def sync_start_from(body: StartFromIn, c: ContainerDep, window: WindowDep) -> dict[str, Any]:
    """A computer without a vault takes over the one in the repository."""
    with c.secrets_vault.one_call():
        session = c.vault_sync.start_from(
            body.address, body.passphrase, window.browser,
            understood=body.understood, anyway=body.open_anyway,
        )  # fmt: skip
    return {"session": session, **_status(c, replace(window, token=session))}


@router.post("/sync/now")
def sync_now(c: ContainerDep, window: WindowDep) -> dict[str, Any]:
    """In the background: follow it in ``status``."""
    c.secrets_vault.check_window(window)
    c.vault_sync.now()
    return _status(c, window)


@router.post("/sync/seen")
def sync_seen(c: ContainerDep, window: WindowDep) -> dict[str, Any]:
    """The person read ``notice`` and ``both_changed``: both are empty from now on."""
    c.secrets_vault.check_window(window)
    c.vault_sync.seen()
    return _status(c, window)


@router.post("/sync/pause")
def sync_pause(body: PauseIn, c: ContainerDep, window: WindowDep) -> dict[str, Any]:
    c.secrets_vault.check_window(window)
    c.vault_sync.pause(body.paused)
    return _status(c, window)


@router.post("/sync/disconnect")
def sync_disconnect(c: ContainerDep, window: WindowDep) -> dict[str, Any]:
    """Deletes nothing, here or there."""
    c.secrets_vault.check_window(window)
    c.vault_sync.disconnect()
    return _status(c, window)


@router.post("/sync/open-theirs")
def sync_open_theirs(body: TheirsIn, c: ContainerDep, window: WindowDep) -> dict[str, Any]:
    """The other place has another passphrase: with it both are brought together. ``session``: a
    new one when the vault here has that passphrase from now on, else the same as before."""
    session = c.vault_sync.bring_in(window, body.passphrase, anyway=body.open_anyway)
    window = replace(window, token=session) if session else window
    return {"session": window.token, **_status(c, window)}


@router.post("/check-sheet")
def check_sheet(body: SheetIn, c: ContainerDep, window: WindowDep) -> dict[str, Any]:
    """Does the passphrase as written on the recovery sheet open the file?"""
    with c.secrets_vault.one_call():
        c.secrets_vault.check_sheet(window, body.passphrase)
    return {"opens": True}
