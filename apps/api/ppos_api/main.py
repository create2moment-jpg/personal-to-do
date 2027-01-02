"""FastAPI application factory."""

from __future__ import annotations

import logging
import mimetypes
import sqlite3
import time
from collections.abc import Awaitable, Callable
from contextlib import closing

import anyio
from fastapi import FastAPI, HTTPException, Request, Response
from fastapi.exception_handlers import request_validation_exception_handler
from fastapi.exceptions import RequestValidationError
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse, JSONResponse
from fastapi.staticfiles import StaticFiles
from starlette.concurrency import run_in_threadpool
from starlette.middleware.gzip import GZipMiddleware
from starlette.types import ASGIApp, Message, Receive, Scope, Send

from ppos import __version__
from ppos.ai.provider import AIOutputError, AIUnavailableError
from ppos.infrastructure.backup import restore_notice
from ppos.infrastructure.config import REPO_ROOT, Settings
from ppos.infrastructure.db import connect, using
from ppos.infrastructure.document_store import sweep_parts
from ppos.infrastructure.migrations import current_version
from ppos.infrastructure.ocr import sweep_leftovers
from ppos.infrastructure.restore_count import DataRestoredError, only_into
from ppos.infrastructure.updater import Updater
from ppos.shared.clock import Clock
from ppos.shared.errors import (
    ConflictError,
    DataBoundaryError,
    GoneError,
    KeptAsCopyError,
    LockedError,
    NotFoundError,
    PposError,
    TooManyAttemptsError,
    ValidationError,
)
from ppos_api import desktop_look, ending, picture_reader, security, unused_look
from ppos_api.deps import WorkspaceDep, current_workspace
from ppos_api.maintenance import (
    DATA_HEADER,
    RESTORED_HEADER,
    RESTORED_MESSAGE,
    RESTORING_MESSAGE,
    STOP_MESSAGE,
    Maintenance,
)
from ppos_api.routes import (
    ai,
    ask,
    assistant,
    backup,
    board_outcomes,
    board_pptx,
    boards,
    book,
    brainstorm,
    career,
    checklists,
    diagram,
    dialogues,
    documents,
    drawings,
    export_all,
    goals,
    habits,
    lock,
    mandala,
    markup,
    minutes,
    note_homes,
    note_lines,
    note_properties,
    note_tidy,
    notes,
    people,
    picture_text,
    planning,
    prepare,
    reminders,
    renewals,
    reviews,
    scratch,
    secrets_vault,
    skills,
    snippets,
    speech,
    sprints,
    storage,
    tasks,
    timebox,
    update,
    workflows,
)
from ppos_api.routes import time as time_routes
from ppos_api.schemas import HealthOut
from ppos_api.stop_on_leave import StopOnLeave
from ppos_api.workspace import open_workspace

log = logging.getLogger("ppos.api")
mimetypes.add_type("application/manifest+json", ".webmanifest")  # installable app manifest

_STATUS: dict[type[Exception], int] = {
    AIUnavailableError: 503,
    AIOutputError: 502,
    NotFoundError: 404,
    ValidationError: 422,
    ConflictError: 409,
    KeptAsCopyError: 409,
    GoneError: 410,
    LockedError: 423,
    TooManyAttemptsError: 429,
    DataBoundaryError: 500,
}


class _StaticGZip:
    """Compress the app page and its assets, but never /api (streamed AI answers stay live)."""

    def __init__(self, app: ASGIApp) -> None:
        self.app = app
        self.gzip = GZipMiddleware(app, minimum_size=1024)

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        if scope["type"] == "http" and not scope["path"].startswith("/api/"):
            await self.gzip(scope, receive, send)
        else:
            await self.app(scope, receive, send)


class _PageGone:
    """A page that goes away before its answer is no error (B-166).

    A file or a stream answer stops as soon as the browser hangs up, before it has said anything;
    every ``call_next`` above it then raises ``No response returned``. That is dropped with one
    short line, only when the hang-up was really heard. Every other error goes on, to be logged."""

    def __init__(self, app: ASGIApp) -> None:
        self.app = app

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        gone = False

        async def listen() -> Message:
            nonlocal gone
            message = await receive()
            gone = gone or message["type"] == "http.disconnect"
            return message

        try:
            await self.app(scope, listen, send)
        except RuntimeError as exc:
            if not gone or str(exc) != "No response returned.":
                raise
            log.info("a page went away before its answer")


class _ImmutableAssets(StaticFiles):
    """Hashed build files never change: let the browser keep them for a year."""

    async def get_response(self, path: str, scope: Scope) -> Response:
        response = await super().get_response(path, scope)
        if response.status_code == 200:
            response.headers["Cache-Control"] = "public, max-age=31536000, immutable"
        return response


def _built_at(settings: Settings) -> int:
    """Without git, the web build's time tells one install from the next."""
    try:
        return int((settings.web_dist_dir / "index.html").stat().st_mtime)
    except OSError:
        return 0


def _named(response: Response, state: str) -> Response:
    """Names the state of the data this answer was read from; the page sends it with its writes.
    ``state``: from before it was read. If a restore came in between, the next answer names another
    one and the page knows. Only on answers the browser never keeps: an old one would name an old
    state."""
    if response.headers.get("content-type", "").startswith("application/json"):
        response.headers[DATA_HEADER] = state
    return response


def _restored(maintenance: Maintenance) -> JSONResponse:
    return JSONResponse(
        {"detail": RESTORED_MESSAGE, "error": "Restored"},
        status_code=412,
        headers={RESTORED_HEADER: maintenance.state},
    )


def _restoring(message: str = RESTORING_MESSAGE) -> JSONResponse:
    return JSONResponse(
        {"detail": message, "error": "Restart" if message == STOP_MESSAGE else "Restoring"},
        status_code=503,
        headers={"Retry-After": "1"},
    )


LOCK_NOW = "/api/lock/lock"  # always goes through: it only drops the key, and reads no data
READ_WAITS = 5.0  # seconds, while the app forgets the old data or another process swaps it
RESTORE_WAITS = 30.0  # for the restore in the app
SWAP_WAITS = 60.0  # the write that found out: running writes and the swap, then the forgetting


async def _admit(maintenance: Maintenance, write: bool) -> str | None:
    """Count the request in (None), or say why not. A restore from outside is noticed here, and
    forgotten about before anything else is done. Waiting takes no worker thread: however many
    wait, what they wait for can go on."""
    started = maintenance.catch_up()
    begun = time.monotonic()
    while True:
        if maintenance.busy:
            # a write waits only if it is the one that found out; another is told to try again
            refused: str | None = maintenance.refusal() or RESTORING_MESSAGE
            if write and not (started and maintenance.forgetting):
                return refused
        else:
            refused = maintenance.refusal()
            if refused is None:
                begin = maintenance.begin_write if write else maintenance.try_begin_read
                if begin():
                    return None
                continue
            if refused == STOP_MESSAGE or write:
                return refused
            maintenance.catch_up()
        limit = RESTORE_WAITS if maintenance.restoring else READ_WAITS
        if time.monotonic() - begun > (SWAP_WAITS if write else limit):
            return refused
        await anyio.sleep(0.02 if maintenance.busy else 0.1)


def _overtaken(request: Request, maintenance: Maintenance) -> JSONResponse:
    """A restore came while this was written. A page has to be loaded again; what came without a
    mark can be sent once more."""
    return _restored(maintenance) if DATA_HEADER in request.headers else _restoring()


def create_app(settings: Settings | None = None, clock: Clock | None = None) -> FastAPI:
    settings = settings or Settings()
    workspace = open_workspace(settings, clock)

    security.log_paths_only()
    app = FastAPI(
        title="Personal Productivity & AI OS", version=__version__, lifespan=ending.lifespan
    )
    app.state.workspace = workspace  # read by deps.current_workspace only
    # shortcuts for tests and scripts; the app itself asks current_workspace
    app.state.container = workspace.container
    app.state.api_token = workspace.api_token
    app.state.maintenance = workspace.maintenance
    app.state.updater = Updater(REPO_ROOT, settings.local_data_dir, settings=settings)
    # the version this process runs: a page that loaded another one must not go on saving
    build = app.state.updater.running_build or f"{__version__}-{_built_at(settings)}"
    if secrets_vault.switched_off(settings) is None:
        workspace.container.vault_sync.start()  # does nothing until the owner set it up
    sweep_leftovers(settings.local_data_dir / "cache" / "ocr")  # of a reading the app died in
    sweep_parts(settings.local_data_dir)  # of an upload the app was killed in
    picture_reader.start(workspace.container.picture_text, workspace.maintenance)
    desktop_look.start(workspace.container.desktop_reminders, workspace.maintenance)
    unused_look.start(workspace.container.free_space, workspace.maintenance, workspace.auto_backup)
    workspace.container.speech.should_stop = lambda: workspace.maintenance.busy
    workspace.container.speech.write_later = workspace.maintenance.write_later
    secrets_vault.install(app, settings)  # first, so it runs last: after the guard below
    app.add_middleware(
        CORSMiddleware,
        allow_origins=settings.trusted_origins,
        allow_methods=["*"],
        allow_headers=["*"],
    )

    app.add_middleware(_StaticGZip)

    @app.middleware("http")
    async def _outdated(
        request: Request, call_next: Callable[[Request], Awaitable[Response]]
    ) -> Response:
        """A page left open from before an update names its version: its writes are refused (503,
        so it keeps the text and tries again after it was reloaded)."""
        seen = request.headers.get("x-ppos-build")
        if request.url.path == LOCK_NOW:
            return await call_next(request)
        if seen and seen != build and request.method not in ("GET", "HEAD", "OPTIONS"):
            return JSONResponse(
                {"detail": "Reload this page to go on.", "error": "Updated"},
                status_code=503,
                headers={"X-PPOS-Updated": build},
            )
        return await call_next(request)

    @app.middleware("http")
    async def _maintenance(
        request: Request, call_next: Callable[[Request], Awaitable[Response]]
    ) -> Response:
        path = request.url.path
        if not path.startswith("/api/") or (path == LOCK_NOW and request.method == "POST"):
            return await call_next(request)
        maintenance = current_workspace(request).maintenance
        if path == "/api/health":  # answers during a restore too, which can still be undone
            maintenance.catch_up()
            state = maintenance.state
            response = await call_next(request)
            return response if maintenance.restoring else _named(response, state)
        write = request.method not in ("GET", "HEAD", "OPTIONS")
        if write and (path.startswith("/api/backup/restore") or path.endswith("/put-back")):
            return await call_next(request)  # the restore takes the exclusive hold itself
        if refused := await _admit(maintenance, write):
            return _restoring(refused)
        if not write:
            state = maintenance.state
            try:
                return _named(await call_next(request), state)
            except (sqlite3.Error, OSError):
                if maintenance.being_replaced(state):
                    return _restoring()
                raise
            finally:
                maintenance.end_read()
        wrote = True
        state = maintenance.state
        try:
            if not maintenance.concerns(path):
                return _named(await call_next(request), state)
            # without a mark (a script, an older page, text held over a restore) nothing is known
            # about before, but the data must not change under it either
            if request.headers.get(DATA_HEADER, state) != state:
                wrote = False
                return _restored(maintenance)
            with only_into(maintenance.on_disk):
                if state != maintenance.state:
                    return _overtaken(request, maintenance)
                response = await call_next(request)
            # a command-line restore came while it was written: it went away with the old data
            if state != maintenance.state:
                return _overtaken(request, maintenance)
            return _named(response, state)
        except (sqlite3.Error, OSError):
            if maintenance.being_replaced(state):
                return (
                    _restoring() if state == maintenance.state else _overtaken(request, maintenance)
                )
            raise
        finally:
            maintenance.end_write(request=wrote)

    # Added after CORS so it runs first: unknown hosts and missing tokens never reach a route.
    security.install(app, settings)

    @app.exception_handler(PposError)
    async def _ppos_error(_: Request, exc: PposError) -> JSONResponse:
        code = next((c for t, c in _STATUS.items() if isinstance(exc, t)), 400)
        return JSONResponse(
            {"detail": str(exc), "error": type(exc).__name__},
            status_code=code,
            # what is asked for again after unlocking is not answered from the browser's memory
            headers={"Cache-Control": "no-store"} if code == 423 else None,
        )

    @app.exception_handler(DataRestoredError)
    async def _data_restored(request: Request, _: DataRestoredError) -> JSONResponse:
        return _overtaken(request, current_workspace(request).maintenance)

    @app.exception_handler(sqlite3.OperationalError)
    @app.exception_handler(OSError)
    async def _disk_full(request: Request, exc: Exception) -> JSONResponse:
        full = await run_in_threadpool(current_workspace(request).disk.failed, exc)
        if full is None:
            raise exc  # any other trouble with a file or the database stays what it is
        log.warning("not done, the disk is full: %s", exc)
        return JSONResponse(
            {"detail": full.message, "help": full.help, "error": "DiskFull"},
            status_code=507,
            headers={"Cache-Control": "no-store"},
        )

    def _half_emoji() -> JSONResponse:
        # a lone half of an emoji (a surrogate) cannot be stored as text: a clear refusal, not a 500
        return JSONResponse(
            {
                "detail": "The text has half an emoji: remove it and save again",
                "error": "ValidationError",
            },
            status_code=422,
        )

    @app.exception_handler(UnicodeEncodeError)
    async def _broken_text(_: Request, exc: UnicodeEncodeError) -> JSONResponse:
        return _half_emoji()

    @app.exception_handler(RequestValidationError)
    async def _bad_request(request: Request, exc: RequestValidationError) -> Response:
        if (vault := secrets_vault.refused_request(request)) is not None:
            return vault  # never repeats what was sent
        try:
            return await request_validation_exception_handler(request, exc)
        except UnicodeEncodeError:
            return _half_emoji()
        except ValueError:  # the answer quotes the input, and NaN cannot be written as JSON
            told = [
                {"loc": list(e["loc"]), "msg": e["msg"], "type": e["type"]} for e in exc.errors()
            ]
            return JSONResponse({"detail": told}, status_code=422)

    @app.middleware("http")
    async def _timing(
        request: Request, call_next: Callable[[Request], Awaitable[Response]]
    ) -> Response:
        start = time.perf_counter()
        response = await call_next(request)
        elapsed_ms = (time.perf_counter() - start) * 1000
        response.headers["Server-Timing"] = f"app;dur={elapsed_ms:.1f}"
        if request.url.path.startswith("/api/"):
            # Structured log; never log request bodies (private content).
            log.debug(  # `ppos serve` lists requests from the access log
                "request", extra={"method": request.method,
                                  "path": secrets_vault.shown_path(request.url.path),
                                  "status": response.status_code, "ms": round(elapsed_ms, 1)},
            )  # fmt: skip
        return response

    app.add_middleware(secrets_vault.NoStore)  # also on what the guard refuses
    app.add_middleware(StopOnLeave)  # listens for the hang-up while a model is waited for
    app.add_middleware(_PageGone)  # outermost

    @app.get("/healthz", include_in_schema=False)
    def healthz() -> dict[str, str]:
        """Liveness for container health checks: no token, no details."""
        return {"status": "ok"}

    @app.get("/api/health", response_model=HealthOut, tags=["system"])
    def health(ws: WorkspaceDep) -> HealthOut:
        settings, maintenance = ws.settings, ws.maintenance
        # the data folder is being swapped: do not open it
        if maintenance.restoring or maintenance.swapping():
            return HealthOut(
                status="restoring",
                version=__version__,
                schema_version=0,
                data_dir=str(settings.local_data_dir),
                workspace=ws.install_id,
                demo=False,
                ai={"enabled": False, "provider": "none", "note": ""},
                restore_epoch=maintenance.epoch,
                restoring=True,
                build=build,
            )
        ws.copier.tick()  # an open page asks every few seconds: a due second copy starts here
        try:
            with using(settings.db_path), closing(connect(settings.db_path)) as conn:
                version = current_version(conn)
        except sqlite3.OperationalError as exc:
            if ws.disk.failed(exc) is None:
                raise
            version = 0
        except sqlite3.DatabaseError:
            version = 0  # unreadable: the page still has to say so (``backup_problem``)
        full = ws.disk.full()
        low = None if full else ws.disk.low()
        return HealthOut(
            status="ok",
            version=__version__,
            schema_version=version,
            data_dir=str(settings.local_data_dir),
            workspace=ws.install_id,
            demo=(settings.local_data_dir / "DEMO").exists(),
            ai={
                "enabled": settings.llm_provider != "none",
                "provider": settings.llm_provider,
                "note": "configure a local model server in Settings → Local AI",
            },
            restore_epoch=maintenance.epoch,
            restore_notice=(restore_notice(settings) or {}).get("message"),
            backup_problem=(ws.auto_backup.problem or {}).get("message"),
            copy_reminder=ws.copier.status()["reminder"],
            build=build,
            disk_full=full.message if full else None,
            disk_low=low.message if low else None,
            disk_help=disk.help or None if (disk := full or low) else None,
        )

    app.include_router(tasks.router)
    app.include_router(timebox.router)
    app.include_router(workflows.router)
    app.include_router(ask.router)
    app.include_router(board_outcomes.router)
    app.include_router(board_pptx.router)
    app.include_router(brainstorm.router)
    app.include_router(boards.router)
    app.include_router(diagram.router)
    app.include_router(export_all.router)
    app.include_router(people.router)
    app.include_router(prepare.router)
    app.include_router(dialogues.router)
    app.include_router(picture_text.router)
    app.include_router(speech.router)
    app.include_router(checklists.router)
    app.include_router(habits.router)
    app.include_router(renewals.router)
    app.include_router(mandala.router)
    app.include_router(reminders.router)
    app.include_router(lock.router)
    app.include_router(note_lines.router)
    app.include_router(markup.router)
    app.include_router(storage.router)
    app.include_router(drawings.router)
    app.include_router(minutes.router)
    app.include_router(note_properties.router)  # before notes: /api/notes/table is not a note id
    app.include_router(note_tidy.router)  # before notes: /api/notes/tidy is not a note id
    app.include_router(note_homes.router)  # before notes: /api/notes/homes is not a note id
    app.include_router(notes.router)
    app.include_router(planning.router)
    app.include_router(sprints.router)
    app.include_router(book.router)
    app.include_router(scratch.router)
    app.include_router(snippets.router)
    app.include_router(secrets_vault.router)
    app.include_router(documents.router)
    app.include_router(career.router)
    app.include_router(ai.router)
    app.include_router(goals.router)
    app.include_router(skills.router)
    app.include_router(reviews.router)
    app.include_router(assistant.router)
    app.include_router(backup.router)
    app.include_router(update.router)
    app.include_router(time_routes.router)

    dist = settings.web_dist_dir
    if (dist / "index.html").exists():
        app.mount("/assets", _ImmutableAssets(directory=dist / "assets"), name="assets")

        @app.get("/{path:path}", include_in_schema=False)
        def spa(path: str) -> FileResponse:
            if path.startswith("api/"):
                raise HTTPException(status_code=404)
            candidate = (dist / path).resolve()
            if path and candidate.is_file() and candidate.is_relative_to(dist.resolve()):
                return FileResponse(candidate, headers={"Cache-Control": "no-cache"})
            return FileResponse(dist / "index.html", headers={"Cache-Control": "no-cache"})

    return app
