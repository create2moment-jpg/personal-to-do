"""The way back into the vault after a forgotten passphrase (docs/specs/vault.md, section 14).

Part of ``SecretsVaultService`` in its own file: it uses the same locks, session and count of wrong
attempts. Two files are written, so the order matters: at a new passphrase the recovery file goes
first and holds the new and the old one; whichever the vault has after a crash, one of them fits.
"""

from __future__ import annotations

import base64
import hashlib
import hmac
import logging
from collections.abc import Callable
from contextlib import suppress
from dataclasses import dataclass, field, replace
from datetime import datetime

from ppos.application.ports import RecoveryKeys, VaultFile
from ppos.application.secrets_vault import SecretsVaultService, Window, save_id
from ppos.domain import secrets_vault as v
from ppos.domain import vault_recovery as r
from ppos.domain.vault_sync import grade
from ppos.shared.clock import new_id
from ppos.shared.errors import ConflictError, LockedError, PposError, ValidationError

log = logging.getLogger("ppos.vault")

_CHANGED_ELSEWHERE = (
    "the code and the answers are right, but the passphrase of this vault was changed since, on "
    "another computer or in another copy, so they do not open it. Nothing was changed. Unlock it "
    "with that newer passphrase; the code then works again. If nobody knows it: run `ppos vault "
    "set-aside` on this computer, then an older version can be opened with the code"
)
_OTHER_VERSION = (
    "the code and the answers are right, but this version was saved with another passphrase: "
    "choose another version. Nothing was changed"
)


@dataclass(frozen=True)
class Offer:
    """For somebody who is locked out: readable without any secret."""

    file: r.RecoveryFile | None
    from_elsewhere: bool  # the vault file was not saved here: its passphrase may be another one


@dataclass(frozen=True)
class RecoveryInfo:
    state: str  # off | on | missing | unfit
    email: str = field(repr=False)
    file: r.RecoveryFile | None
    waiting: bool  # a new code was made and not typed back yet


@dataclass(frozen=True)
class Waiting:
    """A new code that was not typed back yet. In memory only, gone when the vault is locked."""

    file: r.RecoveryFile
    email: str = field(repr=False)
    public: bytes = field(repr=False)
    code: bytes = field(repr=False)  # only its hash
    after_reset: bool = False  # the passphrase was replaced a moment ago


@dataclass(frozen=True)
class Done:
    """What a change of the way back in did."""

    token: str | None = field(repr=False)  # of this window, when the passphrase changed
    passphrase_changed: bool
    old_code_opens: str  # none (there was no code) | current | older (vault files from before)


def _hash(code: str) -> bytes:
    return hashlib.sha256(code.encode()).digest()


class VaultRecovery:
    def __init__(self, vault: SecretsVaultService, keys: RecoveryKeys) -> None:
        self._vault = vault
        self._keys = keys
        vault.way_back = self

    # --------------------------------------------------------------------- reading
    def _read(self) -> r.RecoveryFile | None:
        blob = self._vault._store.read_recovery()
        return None if blob is None else r.load(blob)

    def _read_if_good(self) -> r.RecoveryFile | None:
        with suppress(v.VaultFileError):
            return self._read()
        return None

    def offer(self) -> Offer:
        file = self._vault._store.read()
        elsewhere = file is not None and not self._vault._store.knows(file.digest)
        return Offer(self._read(), elsewhere)

    def info(self, window: Window) -> RecoveryInfo:
        """Does not count as use."""
        with self._vault._state:
            s = self._vault._of_window(window)
            note, waiting = s.doc.recovery, s.waiting is not None
        there = self._vault._store.read_recovery() is not None
        file = self._read_if_good()
        if note is None:
            state = "unfit" if there else "off"
        elif not there:
            state = "missing"
        else:
            fits = file is not None and file.fits(note)
            known = file is not None and any(x.id == note.sealed for x in file.sealed)
            state = "on" if fits and known else "unfit"
        return RecoveryInfo(state, note.email if note else "", file, waiting)

    # --------------------------------------------------------------- set up, renew, off
    def begin(self, window: Window, passphrase: str, setup: r.Setup) -> str:
        """A new code; nothing on the disk changes before ``confirm``. Needs the passphrase:
        somebody at an open window could else make a way in for later."""
        vault = self._vault
        old = v.normalise_passphrase(passphrase)
        vault._protect()
        with vault._one_at_a_time():
            with vault._state:
                s = vault._of_window(window)
                s.last_used = vault._now()
            vault._try_open(old)
            code, waiting = self._make(setup, vault._clock.now())
            with vault._state:
                if vault._session is not s or vault._of_window(window) is not s:
                    raise LockedError("the vault was locked in the meantime: begin again")
                s.last_used = vault._now()
                s.waiting = waiting
        return code

    def _make(self, setup: r.Setup, now: datetime) -> tuple[str, Waiting]:
        code, recovery_id, private = r.new_code(), new_id(), self._keys.new_private()
        plain = r.read_code(code)
        locked = self._vault._cipher.encrypt(
            r.dump_private(recovery_id, private), r.key_text(plain, setup.answers), strong=True
        )
        hint = r.email_hint(setup.email) if setup.email else ""
        file = r.RecoveryFile(recovery_id, now, hint, setup.questions, locked)
        return code, Waiting(file, setup.email, self._keys.public_of(private), _hash(plain))

    def confirm(
        self,
        window: Window,
        code: str,
        new_passphrase: str | None = None,
        *,
        own_ok: bool = False,
    ) -> Done:
        """The code was typed back: from now on it counts, and the one before does not."""
        vault = self._vault
        vault._open_doc(window)  # locked: say so first
        given = _hash(r.read_code(code))
        new = None
        if new_passphrase is not None:
            new = vault._new_secret(new_passphrase, own_ok=own_ok)
        with vault._file, vault._store.exclusive():
            with vault._state:
                s = vault._of_window(window)
                s.last_used = vault._now()
                waiting, passphrase = s.waiting, bytes(s.passphrase)
                doc, digest = s.doc, s.digest
            if not isinstance(waiting, Waiting):
                raise ConflictError("no code is waiting (the vault was locked?): begin again")
            if not hmac.compare_digest(given, waiting.code):
                raise r.RecoveryCodeError("this is not the code that was just made")
            doc, digest = vault._latest(passphrase, doc, digest)
            file, before = waiting.file, vault._store.read_recovery()
            opens = self._old_code_opens(doc, new is not None or waiting.after_reset)
            now = self._seal(file.id, waiting.public, passphrase)
            file = file.with_passphrase(now)
            if new is not None:  # both: whichever the vault has after a crash, the code opens it
                now = self._seal(file.id, waiting.public, new)
                file = file.with_passphrase(now)
            public = base64.b64encode(waiting.public).decode("ascii")
            note = v.RecoveryNote(file.id, waiting.email, public, file.check, now.id)
            blob = r.dump(file)
            token = self._rewrite(
                window, replace(doc, recovery=note), digest, passphrase, new,
                lambda: vault._store.write_recovery(blob), lambda: self._put_back(before),
            )  # fmt: skip
            try:
                vault.on_new_way_back()
            except (PposError, OSError) as exc:  # the new one counts all the same
                log.warning("the notice about the old code stays: %s", type(exc).__name__)
        return Done(token, new is not None, opens)

    def off(
        self,
        window: Window,
        current: str,
        new_passphrase: str | None = None,
        *,
        own_ok: bool = False,
    ) -> Done:
        """Needs the passphrase, like ``begin``."""
        vault, old = self._vault, v.normalise_passphrase(current)
        new = None
        if new_passphrase is not None:
            new = vault._new_secret(new_passphrase, own_ok=own_ok)
        vault._protect()
        with vault._one_at_a_time(), vault._store.exclusive():
            vault._open_doc(window)
            doc, digest = vault._try_open(old)
            opens = self._old_code_opens(doc, new is not None)
            if doc.recovery is None and new is None:
                vault._store.remove_recovery()  # it belongs to another state of the vault
                return Done(None, False, opens)
            before = vault._store.read_recovery()
            token = self._rewrite(
                window, replace(doc, recovery=None), digest, old, new,
                vault._store.remove_recovery, lambda: self._put_back(before),
            )  # fmt: skip
        return Done(token, new is not None, opens)

    def _old_code_opens(self, doc: v.VaultDoc, new_passphrase: bool) -> str:
        """Copies of the recovery file (every backup has one) keep the passphrase they were made
        with: only a new one shuts them out."""
        if doc.recovery is None and not self._vault._store.has_recovery():
            return "none"
        return "older" if new_passphrase else "current"

    def _put_back(self, blob: bytes | None) -> None:
        if blob is None:
            self._vault._store.remove_recovery()
        else:
            self._vault._store.write_recovery(blob)

    def _rewrite(
        self,
        window: Window,
        doc: v.VaultDoc,
        digest: str,
        current: bytes,
        new: bytes | None,
        before: Callable[[], None],
        undo: Callable[[], None],
    ) -> str | None:
        """Save the vault and, right before it takes its place, the change to the recovery file.
        Returns a new token when the passphrase changed too (the other windows have to unlock)."""
        vault = self._vault
        if new is not None and hmac.compare_digest(new, current):
            raise ValidationError("that is the passphrase the vault has now: choose another one")
        with vault._state:
            s, epoch = vault._of_window(window), vault._epoch
        started: list[bool] = []

        def change_file() -> None:
            started.append(True)
            before()

        doc = v.next_save(doc, save_id(), vault._clock.now())
        try:
            made_from, secret = digest, new or current
            digest = vault._write(doc, secret, digest, strong=new is not None, before=change_file)
        except PposError:
            if started:
                with suppress(PposError):
                    undo()
            raise
        token = None
        if new is None:
            vault._remember(s, doc, digest)
            with vault._state:
                s.waiting = None
        else:
            token = vault._start(epoch, new, doc, digest, window.browser)
        vault._note("changed")
        vault.on_file(digest, grade(secret), made_from)
        return token

    # ------------------------------------------------------- the passphrase changed
    def _seal(self, recovery_id: str, public: bytes, passphrase: bytes) -> r.Sealed:
        name = save_id()
        return r.Sealed(name, self._keys.seal(public, passphrase, f"{recovery_id} {name}"))

    def for_new_passphrase(
        self, doc: v.VaultDoc, passphrase: bytes
    ) -> tuple[v.VaultDoc, Callable[[], None] | None]:
        """The document to save with the new passphrase, and what to do right before that. Without
        a file that fits (another computer) only the document says that the passphrase changed."""
        note = doc.recovery
        if note is None:
            return doc, None
        sealed = self._seal(note.id, base64.b64decode(note.public), passphrase)
        doc = replace(doc, recovery=replace(note, sealed=sealed.id))
        file = self._read_if_good()
        if file is None or not file.fits(note):
            return doc, None
        blob = r.dump(file.with_passphrase(sealed, keep=note.sealed))
        return doc, lambda: self._vault._store.write_recovery(blob)

    def after_unlock(self, doc: v.VaultDoc, passphrase: bytes) -> None:
        """The passphrase was changed elsewhere, or an older version was opened: make the file fit
        again. Never a reason to fail an unlock."""
        note = doc.recovery
        try:
            file = self._read_if_good()
            if note is None or file is None or not file.fits(note):
                return
            if any(x.id == note.sealed for x in file.sealed):
                return
            public = base64.b64decode(note.public)
            data = self._keys.seal(public, passphrase, f"{note.id} {note.sealed}")
            with self._vault._store.exclusive():
                self._vault._store.write_recovery(
                    r.dump(file.with_passphrase(r.Sealed(note.sealed, data)))
                )
        except (PposError, ValueError) as exc:
            log.warning("the recovery file could not be brought up to date: %s", type(exc).__name__)

    def lost_by(self, before: v.VaultDoc, now: v.VaultDoc, *, on_purpose: bool) -> str:
        """The vault is about to become ``now``, brought together with the one of another computer.
        Not empty: the code of this computer will not count any more, which the owner has to know
        (a word of ``domain/vault_sync.py``). ``on_purpose``: it was turned off or renewed there,
        so the file here is set aside too: it would still give the passphrase. Else (set up on
        both) it stays, better than nothing until the owner acts."""
        file = self._read_if_good()
        if file is None or not file.fits(before.recovery) or file.fits(now.recovery):
            return ""
        return "way_back_aside" if on_purpose else "way_back"

    def set_aside(self) -> Callable[[], None]:
        """Returns how to undo it."""
        store = self._vault._store
        name = store.set_recovery_aside()
        return lambda: None if name is None else store.take_recovery_back(name)

    # ----------------------------------------------------------------------- the reset
    def reset(
        self,
        window: Window,
        code: str,
        answers: tuple[str, ...],
        new_passphrase: str,
        version: str | None = None,
        *,
        anyway: bool = False,
        own_ok: bool = False,
    ) -> tuple[str | None, str | None]:
        """The token of this window (None: changed, but locked in the meantime) and a new code
        (None: not made, the old one stays valid). An error: nothing was changed."""
        vault, plain = self._vault, r.read_code(code)
        secret = vault._new_secret(new_passphrase, own_ok=own_ok)
        vault._protect()
        epoch = vault._epoch_now()
        with vault._one_at_a_time(), vault._store.exclusive():
            file = self._read()
            if file is None:
                raise ConflictError("the way back in is not set up on this computer")
            current, target = self._target(window, version)
            private = self._open_private(file, plain, answers, anyway=anyway)
            doc, opened = self._open_vault(file, private, target, version, anyway=anyway)
            note = doc.recovery
            email = note.email if note else ""
            # an older version may name another recovery file, or none: from now on it is this one
            public = base64.b64encode(self._keys.public_of(private)).decode("ascii")
            note = v.RecoveryNote(file.id, email, public, file.check, opened)
            doc = replace(doc, recovery=note)
            doc, before = self.for_new_passphrase(doc, secret)
            doc = v.next_save(doc, save_id(), vault._clock.now())
            digest = vault._write(
                doc, secret, current.digest if current else None, strong=True, before=before
            )
            token = vault._start(epoch, secret, doc, digest, window.browser)
            vault._note("recovered")
            made_from = current.digest if current is not None and version is None else None
            vault.on_file(digest, grade(secret), made_from)
            fresh = None
            if token is not None:
                vault._note("unlocked")
                fresh = self._new_code(r.Setup(email, file.questions, answers))
        return token, fresh

    def _target(self, window: Window, version: str | None) -> tuple[VaultFile | None, VaultFile]:
        """The current file and the one to open: the same rules as for unlocking."""
        store = self._vault._store
        current = store.read()
        if version is not None:
            self._vault._may_open_version(current, window)
            return current, store.read_version(version)
        if current is None:
            raise v.VaultFileError("the vault file is missing: choose a previous version")
        return current, current

    def _open_private(
        self, file: r.RecoveryFile, code: str, answers: tuple[str, ...], *, anyway: bool
    ) -> bytes:
        """Counted and slowed down together with wrong passphrases."""
        vault = self._vault
        vault._check_wait()
        payload = None
        with suppress(v.WrongPassphraseError):
            payload = vault._cipher.decrypt(file.locked, r.key_text(code, answers), anyway=anyway)
        vault._count(wrong=payload is None)
        if payload is None:
            raise r.WrongRecoveryError
        return r.load_private(payload, file.id)

    def _open_vault(
        self,
        file: r.RecoveryFile,
        private: bytes,
        target: VaultFile,
        version: str | None,
        *,
        anyway: bool,
    ) -> tuple[v.VaultDoc, str]:
        """With the name of the locked passphrase that fits."""
        for sealed in file.sealed:
            passphrase = self._keys.unseal(private, sealed.data, f"{file.id} {sealed.id}")
            if passphrase is None:
                continue
            with suppress(v.WrongPassphraseError):
                payload = self._vault._cipher.decrypt(target.blob, passphrase, anyway=anyway)
                return v.load(payload), sealed.id
        raise r.RecoveryOutdatedError(_OTHER_VERSION if version else _CHANGED_ELSEWHERE)

    def _new_code(self, setup: r.Setup) -> str | None:
        """The passphrase is changed already, so nothing here may look like a failure."""
        vault = self._vault
        with vault._state:
            s = vault._session
        try:
            code, waiting = self._make(setup, vault._clock.now())
        except PposError as exc:
            log.warning("no new recovery code was made: %s", type(exc).__name__)
            return None
        with vault._state:
            if s is None or vault._alive() is not s:
                return None
            s.last_used = vault._now()
            s.waiting = replace(waiting, after_reset=True)
        return code
