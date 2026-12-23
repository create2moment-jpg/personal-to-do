"""The vault's copy in a private Git repository of its own (docs/specs/vault.md, section 15).

A save never waits for this: it is written here first, and a thread in the background sends it a
little later. One run: look at the other place, keep what is there among the versions, bring both
together when they differ, send. What needs the passphrase waits until the vault is open.
"""

from __future__ import annotations

import hashlib
import logging
import threading
import time
from collections.abc import Callable, Iterator
from contextlib import AbstractContextManager, nullcontext, suppress
from dataclasses import dataclass
from datetime import datetime
from pathlib import Path

from ppos.application.ports import RemoteState, SyncNotesStore, VaultFileStore, VaultRemote
from ppos.application.secrets_vault import BroughtIn, SecretsVaultService, Window
from ppos.domain import secrets_vault as v
from ppos.domain import vault_sync as rules
from ppos.domain.vault_sync import VaultSyncError
from ppos.shared.clock import Clock
from ppos.shared.errors import ConflictError, LockedError, PposError, ValidationError

log = logging.getLogger("ppos.vault_sync")

AFTER_SAVE = 20.0  # seconds: several changes in a row become one commit
AFTER_START = 5.0
AFTER_UNLOCK = 1.0
RETRY = 600.0
BUSY = 15.0
_PAUSED = "the sync is paused: switch it on again first"
ROUNDS = 4  # somebody else may send at the same moment


@dataclass(frozen=True)
class SyncStatus:
    state: str  # off | paused | running | synced | pending | waiting | problem
    reason: str | None  # for waiting and problem: a key of ``rules.REASONS``
    message: str | None
    kind: str | None
    public: bool | None
    last_ok: datetime | None
    both_changed: tuple[str, ...]  # entries of the last merge that are worth a look
    notice: str | None = None  # a key of ``rules.NOTICES``, until ``seen``


@dataclass(frozen=True)
class Looked:
    """What a test of the connection found. Nothing was changed on either side."""

    found: str  # empty | vault
    same: bool  # the vault there is the file that is here
    kind: str
    public: bool | None
    passphrase: str  # strong | own (needs a separate yes) | weak (change it first)
    warnings: tuple[str, ...]


class VaultSyncService:
    def __init__(
        self,
        vault: SecretsVaultService,
        store: VaultFileStore,
        remote: VaultRemote,
        notes: SyncNotesStore,
        clock: Clock,
    ) -> None:
        self._vault = vault
        self._store = store
        self._remote = remote
        self._notes = notes
        self._clock = clock
        # Around every use of the data folder: the app makes a restore and this wait for each other.
        self.hold: Callable[[], AbstractContextManager[None]] = nullcontext
        self._wake = threading.Condition()
        self._due: float | None = None
        self._thread: threading.Thread | None = None
        self._automatic = False  # only the running app sends by itself, not a command
        self._running = False
        self._both: tuple[str, ...] = ()
        self._made_from: dict[str, str] = {}  # each save of this run of the app: from which file
        vault.on_file = self._on_file
        vault.on_news = self._on_news
        vault.on_new_way_back = self._way_back_is_new
        vault.on_own_passphrase = self._own_passphrase_is_fine
        vault.needs_strong = lambda: notes.read().on

    # ------------------------------------------------------------------- status
    def status(self, *, details: bool = False) -> SyncStatus:
        """From files on this computer only: quick, and never waits for the other place.
        ``details``: for a window that unlocked the vault."""
        notes = self._notes.read()
        if not notes.on:
            return SyncStatus("off", None, None, None, None, None, ())
        reason = notes.reason
        file = self._store.read()
        if notes.paused:
            state, reason = "paused", None
        elif self._running or self._starts_now():
            state, reason = "running", None
        elif reason is not None:
            state = "waiting" if reason in rules.WAITING else "problem"
        else:
            same = file is not None and file.digest == notes.synced
            state = "synced" if same else "pending"
        message = rules.REASONS.get(reason) if reason else None
        both = self._both if details else ()
        return SyncStatus(
            state, reason, message, notes.kind, notes.public, notes.last_ok, both, notes.notice
        )

    def _starts_now(self) -> bool:
        with self._wake:
            return self._due is not None and self._due - time.monotonic() < 0.5

    # ------------------------------------------------------------- set up and change
    def look(self, window: Window, address: str) -> Looked:
        """Try the address: does the login work, and what is there?"""
        self._vault.check_window(window)
        with self._remote.one_run(), self._remote.trial(address) as trial:
            theirs = self._remote.fetch(trial, history=True)
            public = self._remote.is_public(trial)
            kind = self._remote.kind(trial)
        self._vault.check_window(window)
        file, opened = self._store.read(), self._vault.open_file()
        return Looked(
            found="vault" if theirs.blob else "empty",
            same=file is not None and theirs.blob == file.blob,
            kind=kind,
            public=public,
            passphrase=opened[1] if opened else rules.WEAK,
            warnings=((rules.PUBLIC,) if public else ()) + rules.WARNINGS,
        )

    def connect(
        self, window: Window, address: str, *, understood: bool, own_ok: bool = False
    ) -> None:
        """Switch it on. The first run follows (``run`` or ``run_soon``). ``own_ok``: yes to a
        passphrase the owner made up."""
        self._vault.check_window(window)
        self._must_understand(understood)
        opened = self._vault.open_file()
        if opened is None:
            raise LockedError("the vault is locked: enter its passphrase")
        if opened[1] == rules.WEAK:
            raise ValidationError(
                f"change the passphrase of the vault first: {rules.STRONGER}. Every version in the "
                "other place keeps the passphrase it was sent with"
            )
        if opened[1] == rules.OWN and not own_ok:
            raise rules.OwnPassphraseError
        with self._remote.one_run():
            if self._notes.read().on:
                raise ConflictError("the sync is set up already: disconnect it first")
            with self._remote.trial(address) as trial:
                self._remote.fetch(trial, history=True)
                self._switch_on(trial, *opened, own_ok=own_ok)

    @staticmethod
    def _must_understand(understood: bool) -> None:
        if not understood:
            raise ValidationError("read the warnings and confirm them first")

    def _switch_on(
        self, trial: Path, checked: str, grade: str, synced: str | None = None, *, own_ok: bool
    ) -> None:
        public, kind = self._remote.is_public(trial), self._remote.kind(trial)
        self._remote.keep(trial)
        self._notes.change(
            on=True, paused=False, kind=kind, public=public, synced=synced, checked=checked,
            grade=grade, own_ok=own_ok, line=synced, reason=None, last_ok=None, last_try=None,
            notice=None,
        )  # fmt: skip

    def start_from(
        self, address: str, passphrase: str, browser: str = "", *, understood: bool,
        anyway: bool = False,
    ) -> str | None:  # fmt: skip
        """A second computer: take over the vault that is in the repository. Only where there is no
        vault yet. Returns the token of this window (None: locked in the meantime)."""
        self._must_understand(understood)
        if self._store.read() is not None or self._store.has_versions():
            raise ConflictError("there is a vault on this computer already")
        with self._remote.one_run():
            if self._notes.read().on:
                raise ConflictError("the sync is set up already: disconnect it first")
            with self._remote.trial(address) as trial:
                theirs = self._remote.fetch(trial, history=True)
                if theirs.blob is None or theirs.tip is None:
                    raise ConflictError("there is no vault in that repository yet")
                token = self._vault.start_from(theirs.blob, passphrase, browser, anyway=anyway)
                grade = rules.grade(v.normalise_passphrase(passphrase))
                digest = _digest(theirs.blob)
                self._switch_on(trial, digest, grade, digest, own_ok=True)  # it is there already
            self._remote.agreed(theirs.tip)
            self._notes.change(last_ok=self._clock.now())
        self.start()
        return token

    def seen(self) -> None:
        """The owner read the notice and looked at the entries."""
        self._must_be_on()
        self._both = ()
        self._notes.change(notice=None)

    def pause(self, paused: bool) -> None:
        self._must_be_on()
        self._notes.change(paused=paused)
        if paused:
            self._remote.cancel()
        else:
            self.run_soon()

    def disconnect(self) -> None:
        """Deletes nothing: not the vault, not the versions, not what is in the other place."""
        self._notes.change(
            on=False,
            damaged=False,
            reason=None,
            synced=None,
            checked=None,
            own_ok=False,
            line=None,
            notice=None,
        )
        self._remote.cancel()
        with self._remote.one_run(wait=10.0):
            self._notes.change(on=False)
            self._remote.leave()
        self._both = ()

    def _must_be_on(self) -> None:
        if not self._notes.read().on:
            raise ConflictError("the sync is not set up")

    # ----------------------------------------------------------------------- one run
    def run(self) -> SyncStatus:
        """One sync now, in this thread. A problem is in the status, not raised."""
        notes = self._notes.read()
        self._must_be_on()
        if notes.paused:
            raise ConflictError(_PAUSED)
        with self._remote.one_run():
            self._attempt(self._sync)
        return self.status(details=True)

    def bring_in(self, window: Window, passphrase: str, *, anyway: bool = False) -> str | None:
        """The copy in the other place has another passphrase (or needs much more memory): with it
        both are brought together. Returns a new token when the vault has the other passphrase
        from now on, as after changing it."""
        self._vault.check_window(window)
        self._must_be_on()
        token: list[str | None] = []

        def with_theirs(blob: bytes, base: bytes | None) -> BroughtIn:
            brought = self._vault.bring_in(blob, base, passphrase, window, anyway=anyway)
            token.append(brought.token)
            return brought

        with self._remote.one_run():
            self._attempt(lambda: self._sync(with_theirs), typed=True)
        return token[0] if token else None

    def _attempt(self, work: Callable[[], None], *, typed: bool = False) -> None:
        self._running = True
        try:
            self._try(work, typed)
        finally:
            self._running = False  # last: the result is written, the screen sees no gap

    def _try(self, work: Callable[[], None], typed: bool) -> None:
        reason: str | None = None
        error: PposError | None = None
        try:
            work()
        except VaultSyncError as exc:
            reason = exc.reason
        except LockedError:
            reason = "unlock"
        except (v.VaultBusyError, ConflictError):
            reason = "busy"
        except PposError as exc:
            reason, error = "failed", exc
        except Exception as exc:  # its text could hold a path or an address
            log.error("the vault sync failed: %s", type(exc).__name__)
            reason = "failed"
        if error is not None and typed:  # a wrong passphrase: said to the one who typed it
            raise error
        notes = self._notes.read()
        if not notes.on:
            return  # disconnected meanwhile
        now = self._clock.now()
        if notes.paused:
            self._notes.change(last_try=now)  # stopped on purpose
        elif reason is None:
            self._notes.change(reason=None, last_try=now, last_ok=now)
        else:
            self._notes.change(reason=reason, last_try=now)
            log.info("the vault sync stopped: %s", reason)
            if reason in rules.RETRIED:
                self._run_in(RETRY)

    def _sync(self, bring_in: Callable[[bytes, bytes | None], BroughtIn] | None = None) -> None:
        for _ in range(ROUNDS):
            theirs = self._remote.fetch()
            blob = self._ready_to_send(theirs, bring_in or self._vault.bring_in)
            if blob is None:
                return
            self._still_on()
            try:
                self._remote.push(blob, theirs, self._clock.now().timestamp())
            except VaultSyncError as exc:
                if exc.reason != "busy":
                    raise
                continue  # somebody else was faster: look again
            sent, notes = _digest(blob), self._notes.read()
            newer = notes.line is not None and notes.checked == notes.line  # saved in between
            self._notes.change(synced=sent, line=notes.line if newer else sent)
            return
        raise VaultSyncError("busy")

    def _still_on(self) -> None:
        notes = self._notes.read()
        if not notes.on or notes.paused:
            raise VaultSyncError("failed")

    def _ready_to_send(
        self, theirs: RemoteState, bring_in: Callable[[bytes, bytes | None], BroughtIn]
    ) -> bytes | None:
        """The file to send, or None when both places have the same. The other copy is kept among
        the versions before anything else happens with it."""
        with self.hold():
            file = self._store.read()
            if theirs.blob is not None:
                self._store.keep_outside(theirs.blob)
            if file is None:
                raise VaultSyncError("no_file")
            if theirs.blob is None or theirs.tip is None:
                self._notes.change(line=file.digest)
                return self._allowed(file.blob, file.digest)
            if theirs.blob != file.blob:
                base = self._remote.base()
                # Only ours changed, and it surely goes on from there (a restored backup or an older
                # version does not): nothing to open.
                line = self._notes.read().line
                if base == theirs.blob and self._goes_on(file.digest, line, _digest(theirs.blob)):
                    self._notes.change(line=file.digest)
                    return self._allowed(file.blob, file.digest)
                brought = bring_in(theirs.blob, base)
                self._both = brought.both_changed or self._both
                self._notes.change(checked=brought.digest, grade=brought.grade, line=brought.digest)
                if brought.known_there:  # a passphrase the owner said yes to elsewhere
                    self._notes.change(own_ok=True)
                file = self._store.read()
                if file is None:
                    raise VaultSyncError("no_file")
                if theirs.blob != file.blob:
                    return self._allowed(file.blob, file.digest)
            # Noted first: Git takes its time, and a save meanwhile goes on from this file.
            self._notes.change(synced=file.digest, line=file.digest)
            self._remote.agreed(theirs.tip)
            return None

    def _goes_on(self, digest: str, *known: str | None) -> bool:
        """Is this file one of ``known``, or saved from one of them? A save can come in the middle
        of a run, which then notes an older file as the newest: the way back is looked up here."""
        seen: str | None = digest
        while seen is not None and seen not in known:
            seen = self._made_from.get(seen)
        return seen is not None

    def _allowed(self, blob: bytes, digest: str) -> bytes:
        """Every version in the other place stays there for ever, with the passphrase it has."""
        opened, notes = self._vault.open_file(), self._notes.read()
        if opened is not None and opened[0] == digest:
            grade = opened[1]
        elif notes.checked == digest:
            grade = notes.grade
        else:
            raise VaultSyncError("not_checked")
        if grade != rules.STRONG and not (grade == rules.OWN and notes.own_ok):
            raise VaultSyncError("weak_passphrase")
        return blob

    # ------------------------------------------------------------------ by itself
    def start(self) -> None:
        """For the running app: from now on it also runs by itself, first a moment after this."""
        self._automatic = True
        with suppress(OSError):
            if self._notes.read().on:
                self._run_in(AFTER_START)

    def run_soon(self) -> None:
        self._run_in(0.0)

    def now(self) -> None:
        """The button "Sync now" on the screen: in the background."""
        self._must_be_on()
        if self._notes.read().paused:
            raise ConflictError(_PAUSED)
        self.run_soon()

    def _on_news(self, older: bool, way_back: str) -> Callable[[], None]:
        unseen = self._notes.read().notice
        notice = rules.add_notice(unseen, older=older, way_back=way_back)
        self._notes.change(notice=notice)
        return lambda: self._undo_news(unseen)

    def _undo_news(self, notice: str | None) -> None:
        self._notes.change(notice=notice)

    def _way_back_is_new(self) -> None:
        unseen = self._notes.read().notice
        settled = rules.without_way_back(unseen)
        if settled != unseen:
            self._notes.change(notice=settled)

    def _own_passphrase_is_fine(self) -> None:
        self._notes.change(own_ok=True)

    def _on_file(self, digest: str, grade: str, made_from: str | None) -> None:
        """The vault was saved or opened. Never raises: the save is done."""
        if made_from is not None and made_from != digest:
            self._made_from[digest] = made_from
        try:
            notes = self._notes.read()
            if not notes.on or notes.damaged:
                return
            goes_on = made_from is not None and made_from in (notes.line, notes.synced)
            self._notes.change(checked=digest, grade=grade, line=digest if goes_on else notes.line)
            self._run_in(AFTER_UNLOCK if notes.synced == digest or notes.reason else AFTER_SAVE)
        except Exception as exc:
            log.warning("the vault sync missed a save: %s", type(exc).__name__)

    def _run_in(self, seconds: float) -> None:
        if not self._automatic:
            return
        with self._wake:
            at = time.monotonic() + seconds
            self._due = at if self._due is None else min(self._due, at)
            if self._thread is None or not self._thread.is_alive():
                self._thread = threading.Thread(target=self._loop, name="vault-sync", daemon=True)
                try:
                    self._thread.start()
                except RuntimeError:  # no thread left: the next save tries again
                    self._thread = None
            self._wake.notify_all()

    def _loop(self) -> None:
        for _ in self._due_runs():
            try:
                self.run()
            except v.VaultBusyError:  # a command or a test of the connection runs
                self._run_in(BUSY)
            except (PposError, OSError):
                pass  # switched off or paused in the meantime
            finally:
                self._running = False

    def _due_runs(self) -> Iterator[None]:
        while True:
            with self._wake:
                if self._due is None:
                    self._thread = None
                    return  # nothing planned: no thread is kept
                left = self._due - time.monotonic()
                if left > 0:
                    self._wake.wait(left)
                    continue
                self._due = None
                self._running = True  # already now: the screen must not see a gap
            yield


def _digest(blob: bytes) -> str:
    return hashlib.sha256(blob).hexdigest()
