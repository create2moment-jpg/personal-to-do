"""Note use cases: autosave with coalesced version history, restore, links."""

from __future__ import annotations

import hashlib
import threading
from collections.abc import Callable, Mapping, Sequence
from dataclasses import replace
from datetime import date, timedelta
from typing import Any

from ppos.application.idempotency import RecentCreates, Request, fit_title
from ppos.application.kept_links import DRAWN, KeptLinks, name_taken, purged, something_locked
from ppos.application.locking import LockService
from ppos.application.note_properties import came_back, open_values, seal_values
from ppos.application.pictures import LockedPictures
from ppos.application.ports import NoteQuery, UnitOfWork, UnitOfWorkFactory
from ppos.application.trash import plan_empty, require_same_stamp
from ppos.domain.boards import MAX_IMAGE, MIME, Board, image_ext
from ppos.domain.note_content import closed_box, closer
from ppos.domain.note_homes import NoteHome, Placement, placement
from ppos.domain.note_refresh import Fresh, add_news, write
from ppos.domain.notes import EntityType, Link, Note, NoteKind, NoteSummary, NoteVersion
from ppos.domain.pictures import (
    FILE_NAME,
    FOLDERS,
    MAX_FILE_BYTES,
    Picture,
    file_ext,
    pictures_in,
)
from ppos.domain.tasks import normalize_tags
from ppos.domain.wikilinks import (
    fill_outside_code,
    headings,
    link_first_mention,
    linkable,
    mention_finder,
    parse_links,
    rename_board_links,
    rename_links,
    render_template,
    snippet,
    title_key,
)
from ppos.shared.clock import Clock, new_id
from ppos.shared.errors import ConflictError, LockedError, NotFoundError, ValidationError

BOARD_PREFIX = "board:"  # [[board:Title]] embeds a whiteboard in a note
NOTE_EDITABLE_FIELDS = frozenset({"title", "body", "kind", "project_id", "note_date", "tags"})
NOTE_CREATE_FIELDS = NOTE_EDITABLE_FIELDS | {"home", "area_id"}  # later: NoteHomeService.move


# labels of versions whose text the app wrote; what is typed next never goes into one of them
PREPARED, REFRESHED, ADDED = "prepared", "prepared again", "news added"
OVERWRITTEN = "before overwrite"
_WHOLLY_THE_APPS = {PREPARED, REFRESHED}  # "created" is also the label of the owner's own notes
_THE_APPS = {PREPARED, REFRESHED, ADDED}
UNDONE = "preparation undone"  # the text "Put into the note" found, put back
_KEPT_AS_WRITTEN = {"created", *_THE_APPS}


def _is_a(ext: str, data: bytes) -> bool:
    try:
        return image_ext(data) == ext
    except ValidationError:
        return False


def came_from(uow: UnitOfWork, source_id: str | None, note_id: str) -> None:
    """A new note that holds text of the page of a review or dialogue is such a page too: it stays
    out of what collects notes and away from the model, like its source (B-180)."""
    if source_id and source_id in uow.dialogues.pages():
        uow.dialogues.add_page(note_id)


class NoteService:
    def __init__(
        self,
        uow_factory: UnitOfWorkFactory,
        clock: Clock,
        snapshot_interval: timedelta,
        locks: LockService | None = None,
        pictures: LockedPictures | None = None,
    ) -> None:
        self._uow = uow_factory
        self._clock = clock
        self._interval = snapshot_interval
        self._locks = locks
        self._pictures = pictures
        self._recent = RecentCreates()
        self._copy_lock = threading.Lock()  # numbering a copy's title and storing it is one step
        self._inline_ready = False

    # ---------------------------------------------------------------- locking
    def _lock_service(self) -> LockService:
        if self._locks is None:
            raise LockedError("locking is not available")
        return self._locks

    def _open(self, uow: UnitOfWork, note: Note) -> Note:
        """Decrypt a locked note's body (requires the lock to be open)."""
        if note.locked:
            note.body = self._lock_service().open(f"note:{note.id}", uow.notes.sealed_body(note.id))
            note.sealed = False
        return note

    def _visible(self, uow: UnitOfWork, note: Note) -> Note:
        """Decrypt when the lock is open; otherwise the body stays hidden."""
        if note.locked and self._locks is not None and self._locks.is_unlocked():
            return self._open(uow, note)
        return note

    def readable(self, uow: UnitOfWork, note_id: str) -> Note:
        """A note with its text, in the caller's transaction (locked: the lock must be open)."""
        return self._open(uow, _require_note(uow, note_id))

    def _version_body(self, note: Note, v: NoteVersion) -> NoteVersion:
        if not note.locked:
            return v
        locks = self._lock_service()
        body = locks.open(f"note:{note.id}@{v.version}", v.body)
        try:
            title = locks.open(_title_label(note.id, v.version), v.title)
        except (LockedError, ValueError):  # typed by the person: it only looks sealed
            title = v.title
        return NoteVersion(v.note_id, v.version, title, body, v.created_at, v.reason)

    def _hide_old_titles(self, uow: UnitOfWork, note: Note) -> None:
        """A locked note shows its present title only: what it was called before is sealed in its
        versions and blanked in the history. It may be the first line of the text."""
        self._seal_titles(uow, note.id)
        uow.audit.forget_titles("note", note.id, note.title)
        uow.wipe()

    def _seal_titles(self, uow: UnitOfWork, note_id: str | None = None) -> None:
        locks = self._lock_service()
        for i, version, title in uow.notes.older_titles(note_id):
            sealed = locks.seal(_title_label(i, version), title, uow)
            uow.notes.set_version_title(i, version, sealed)

    def seal_old_titles(self) -> None:
        """The versions of notes locked by an older version of the app. Needs the lock open."""
        with self._uow.read() as uow:
            if not uow.notes.older_titles():
                return
        with self._uow() as uow:
            self._seal_titles(uow)
            uow.wipe()
            uow.commit()

    def _save_locked(self, uow: UnitOfWork, note: Note, at: Any, reason: str = "") -> None:
        locks = self._lock_service()
        uow.pictures.closed |= pictures_in(note.body)
        self._arrived(note.id, note.body)
        uow.notes.set_body(note.id, locks.seal(f"note:{note.id}", note.body, uow), True)
        sealed = locks.seal(f"note:{note.id}@{note.version}", note.body, uow)
        uow.notes.add_version(NoteVersion(note.id, note.version, note.title, sealed, at, reason))

    def lock(self, note_id: str) -> Note:
        """Encrypt this note's body and history; it leaves search, links, AI and exports."""
        locks = self._lock_service()
        locks.key()  # must be set up and open
        with self._uow() as uow:
            note = _require_note(uow, note_id)
            if note.locked:
                return self._open(uow, note)
            # a meeting's note: what its small box said before goes under the lock with it
            meeting_id = uow.meetings.meeting_of_note(note_id)
            meeting = uow.meetings.get(meeting_id) if meeting_id else None
            if meeting:
                self.keep_box_history(uow, note, meeting.id, closed_box(meeting.note))
            uow.pictures.closed |= pictures_in(note.body)
            self._arrived(note_id, note.body)
            for v in uow.notes.versions(note_id):
                uow.pictures.closed |= pictures_in(v.body)
                self._arrived(note_id, v.body)
                uow.notes.set_version_body(
                    note_id, v.version, locks.seal(f"note:{note_id}@{v.version}", v.body, uow)
                )
            uow.notes.set_body(note_id, locks.seal(f"note:{note_id}", note.body, uow), True)
            uow.notes.replace_links(note_id, [])
            something_locked(uow)
            # what was typed for a dialogue whose page this is goes under the lock with it
            for d in uow.dialogues.of_note(note_id):
                if not d.sealed:
                    d.content, d.sealed = locks.seal(f"dialogue:{d.id}", d.content, uow), True
                    uow.dialogues.put(d)
            uow.embeddings.delete(f"note:{note_id}")
            seal_values(uow, locks, note_id)
            uow.audit.record("note", note_id, "lock", details={"title": note.title})
            self._hide_old_titles(uow, note)
            uow.commit()
            note.locked, note.sealed = True, False
            return note

    def remove_lock(self, note_id: str) -> Note:
        """Decrypt the note back to normal storage (needs the lock open)."""
        with self._uow() as uow:
            note = _require_note(uow, note_id)
            if not note.locked:
                return note
            self._open(uow, note)
            for v in uow.notes.versions(note_id):
                opened = self._version_body(note, v)
                uow.notes.set_version_body(note_id, v.version, opened.body)
                if opened.title != v.title:
                    uow.notes.set_version_title(note_id, v.version, opened.title)
            uow.notes.set_body(note_id, note.body, False)
            open_values(uow, self._lock_service(), note_id)
            for d in uow.dialogues.of_note(note_id):
                if d.sealed:
                    d.content = self._lock_service().open(f"dialogue:{d.id}", d.content)
                    d.sealed = False
                    uow.dialogues.put(d)
            note.locked = False
            _index_links(uow, note)
            kept = KeptLinks(uow)  # it may have been rewritten while no index saw it
            keys = {title_key(lk.target) for lk in parse_links(note.body)}
            kept.unlocked(note.id, keys, _drawings_of(uow, note.id))
            kept.save()
            uow.audit.record("note", note_id, "unlock", details={"title": note.title})
            uow.commit()
            return note

    def get(self, note_id: str) -> Note:
        with self._uow.read() as uow:
            return self._visible(uow, _require_note(uow, note_id))

    def _fill_inline_tags(self) -> None:
        """Notes saved before #tags were kept get theirs worked out, once."""
        if self._inline_ready:
            return
        with self._uow() as uow:
            if uow.notes.fill_inline_tags():
                uow.commit()
        self._inline_ready = True

    def find(self, query: NoteQuery) -> list[Note]:
        self._fill_inline_tags()
        with self._uow.read() as uow:
            return uow.notes.find(query)

    def count(self, query: NoteQuery) -> int:
        self._fill_inline_tags()
        with self._uow.read() as uow:
            return uow.notes.count(query)

    def page(self, query: NoteQuery) -> tuple[list[NoteSummary], int]:
        """One page of a list (without the texts) and how many notes match in all."""
        self._fill_inline_tags()
        with self._uow.read() as uow:
            return uow.notes.page(query), uow.notes.count(query)

    def star(self, note_id: str, starred: bool = True) -> Note:
        """Star a note so it stays at the top of the list (no new version)."""
        with self._uow() as uow:
            note = _require_note(uow, note_id)
            uow.notes.set_starred(note_id, starred)
            uow.commit()
            note.starred = starred
            return note

    def tags(self) -> list[dict[str, Any]]:
        """Every tag used on a note (its own, and #tags written in its text), with note counts."""
        self._fill_inline_tags()
        with self._uow.read() as uow:
            return [{"tag": t, "count": n} for t, n in uow.notes.tag_counts()]

    def create(
        self,
        title: str = "",
        body: str = "",
        *,
        locked: bool = False,
        reason: str = "created",
        request: Request | None = None,
        also: Callable[[UnitOfWork, Note], None] | None = None,
        copy_of: str | None = None,
        **fields: Any,
    ) -> Note:
        """``also``: written in the same transaction. ``copy_of``: the note this text comes from.

        ``locked``: the note is encrypted from the start (a copy of a locked note), so its text
        never reaches the database, history, search index or link index unsealed. ``reason``:
        ``PREPARED`` for a text the app wrote and may write again. ``request``: as for tasks."""
        if locked:
            self._lock_service().key()  # must be set up and open, before anything is written
        with self._uow() as uow:
            note = self.create_in(
                uow, title, body, request=request, locked=locked, reason=reason, **fields
            )
            if also:
                also(uow, note)
            came_from(uow, copy_of, note.id)
            if also or copy_of:
                note.dialogue_page = note.id in uow.dialogues.pages()
            uow.commit()
            return note

    def create_in(
        self,
        uow: UnitOfWork,
        title: str = "",
        body: str = "",
        *,
        note_id: str | None = None,
        request: Request | None = None,
        private: bool = False,
        locked: bool = False,
        reason: str = "created",
        **fields: Any,
    ) -> Note:
        """``create`` as one step of a larger transaction: the caller commits. ``private``: the
        title comes from locked text, so the history does not repeat it."""
        unknown = set(fields) - NOTE_CREATE_FIELDS
        if unknown:
            raise ValidationError(f"unknown note fields: {sorted(unknown)}")
        now = self._clock.now()
        where = placement(
            fields.pop("home", None), fields.pop("project_id", None), fields.pop("area_id", None)
        )
        require_place(uow, where)
        note = Note(
            id=note_id or (request.id if request else new_id()),
            title=title or ("Untitled" if locked else _title_from_body(body)),
            body=body,
            created_at=now,
            updated_at=now,
            last_snapshot_at=now,
            home=where.home.value,
            project_id=where.project_id,
            area_id=where.area_id,
            **fields,
        )
        if locked:
            uow.notes.add(replace(note, body=""))  # the row never holds the plain text
            self._save_locked(uow, note, now, reason)
            note.locked = True
        else:
            uow.notes.add(note)
            uow.notes.add_version(_snapshot(note, now, reason))
            _index_links(uow, note)
        name_taken(uow, note.title, note.id)
        details = {} if private else {"title": note.title}
        if request:
            details |= request.details
        uow.audit.record("note", note.id, "create", details=details)
        return note

    def create_once(self, client_key: str, title: str, body: str, **fields: Any) -> Note:
        """``create``, but a retry of a request whose answer was lost makes no second note."""
        with self._copy_lock:
            again = self._recent.get(client_key)
            if again is not None:
                try:
                    first = self.get(again)
                    if first.body == body:  # else it is another note to make
                        return first
                except NotFoundError:
                    pass
            made = self.create(title, body, **fields)
            self._recent.remember(client_key, made.id)
            return made

    def create_copy(
        self,
        title: str,
        label: str,
        body: str = "",
        *,
        client_key: str | None = None,
        locked: bool = False,
        **fields: Any,
    ) -> Note:
        """A copy titled "Title (label)", "Title (label 2)"…: the first one no other note has.

        The free number is found and the note stored under one lock, so two copies made at the same
        moment (two tabs, two devices) never end up with the same title, which [[links]] resolve by.
        """
        base = " ".join(title.split()) or "Untitled"
        with self._copy_lock:
            again = self._recent.get(client_key)
            if again is not None:  # a retry of a request whose answer was lost: no second copy
                try:
                    first = self.get(again)
                    if first.body == body:  # the same text: this is the retry, not a new copy
                        # locked between the two tries: the first answer must not stay readable
                        return self.lock(first.id) if locked and not first.locked else first
                except NotFoundError:
                    pass
            with self._uow.read() as uow:
                taken = {title_key(t) for _i, t, _k, _u in uow.notes.titles()}
            name, n = fit_title(base, f" ({label})"), 2
            while title_key(name) in taken:
                name, n = fit_title(base, f" ({label} {n})"), n + 1
            made = self.create(name, body, locked=locked, **fields)
            self._recent.remember(client_key, made.id)
            return made

    def update(
        self,
        note_id: str,
        changes: Mapping[str, Any],
        *,
        force_snapshot: bool = False,
        base_rev: int | None = None,
        propagate_links: bool = True,
        reason: str | None = None,
        keep_stored: bool = False,
        also: Callable[[UnitOfWork], None] | None = None,
    ) -> Note:
        """Autosave entry point.

        Content is written to the note row immediately. History keeps one
        version per editing window: while the window is open, autosaves keep
        the current version row up to date; once the window (snapshot
        interval) has elapsed, or ``force_snapshot`` is set, a new version
        number starts. Earlier windows' versions are never modified, so rapid
        autosaves do not flood history and nothing is silently discarded.

        ``force_snapshot`` with a content change starts a new version at once.
        Without one it *closes the window*: the text saved so far stays as its
        own version and the next change starts a new one (this is what "save a
        version" and "accepting an AI rewrite saves a version first" rely on).

        ``base_rev`` is optimistic concurrency: the revision the caller's text was
        based on. When the note moved on (another tab, a link rename), the save
        is refused with a ConflictError instead of overwriting newer text.

        ``reason`` says why a version is kept (shown in History): a new version is labelled with it
        (``autosave`` when none is given); a bare "save a version" labels the version it closes. A
        deliberate save (``saved``) of text still in an open editing window starts a version of its
        own, so it always shows up.

        ``keep_stored``: the caller writes over text it has not seen ("Overwrite with mine"): the
        stored text is kept in History first. ``also`` writes in the same transaction.
        """
        unknown = set(changes) - NOTE_EDITABLE_FIELDS
        if unknown:
            raise ValidationError(f"fields not editable: {sorted(unknown)}")
        now = self._clock.now()
        with self._uow() as uow:
            note = self._open(uow, _require_note(uow, note_id))
            if base_rev is not None and base_rev != note.rev:  # also for a bare "save a version"
                raise ConflictError(
                    f"this note was changed elsewhere (revision {note.rev}, yours {base_rev}):"
                    " reload it before saving"
                )
            old_title = note.title
            before_version = note.version
            content_changed = any(
                k in changes and changes[k] != getattr(note, k) for k in ("title", "body")
            )
            if not changes:  # a bare "save a version": close the editing window
                if force_snapshot and note.last_snapshot_at is not None:
                    open_window = not note.needs_snapshot(now, self._interval)
                    held = uow.notes.get_version(note.id, note.version)
                    # the label of a text the app wrote tells later that it is not the owner's
                    # "Undo" stays said of its version: the sheet reads there what was taken back
                    apps = held is not None and held.reason in {*_THE_APPS, UNDONE}
                    if reason and not note.locked and (apps or (reason == "saved" and open_window)):
                        note.version += 1  # the text as it is now, kept as a version of its own
                        uow.notes.add_version(_snapshot(note, now, reason))
                    elif reason and not note.locked:
                        uow.notes.set_version_reason(note.id, note.version, reason)
                    note.last_snapshot_at = now - self._interval
                    uow.notes.update(note)
                    uow.commit()
                return note
            starts_new = force_snapshot or note.needs_snapshot(now, self._interval)
            if keep_stored and content_changed:
                self._keep_stored(uow, note, now)
                starts_new = True
            if content_changed and not starts_new:
                # the text a note was created with, or that the app wrote, is a version of its own:
                # an edit within the editing window must not overwrite it
                held = uow.notes.get_version(note.id, note.version)
                starts_new = (
                    held is not None
                    and held.reason in _KEPT_AS_WRITTEN
                    and bool(self._version_body(note, held).body.strip())
                )
            if content_changed and starts_new:
                note.version += 1
                note.last_snapshot_at = now
            if self._pictures is not None and "body" in changes:
                gone = pictures_in(note.body) - pictures_in(str(changes["body"] or ""))
                self._pictures.taken_from(note.id, gone)
            for key, value in changes.items():
                if key == "tags":
                    value = normalize_tags(value)
                elif key == "kind":
                    value = NoteKind(value)
                elif key == "title":
                    value = " ".join(str(value).split()) or "Untitled"
                setattr(note, key, value)
            if "project_id" in changes:  # a note given a project lives there; without one: Inbox
                if note.project_id:
                    where = placement(NoteHome.PROJECT, note.project_id)
                    require_place(uow, where)
                    note.home, note.area_id = where.home.value, None
                elif note.home == NoteHome.PROJECT.value:
                    note.home = NoteHome.INBOX.value
            note.updated_at = now
            note.rev += 1
            Note.__post_init__(note)  # re-validate size limits etc.
            uow.notes.update(note)
            new_version = note.version != before_version
            why = (reason or "autosave") if new_version else ""
            if note.locked:
                if content_changed:
                    self._save_locked(uow, note, now, why)
            elif content_changed:
                uow.notes.add_version(_snapshot(note, now, why))  # upsert (note_id, version)
                _index_links(uow, note)
            if "title" in changes and title_key(old_title) != title_key(note.title):
                if propagate_links:
                    note.links_updated = self._propagate_rename(uow, note, old_title, now)
                else:
                    name_taken(uow, note.title, note.id)
            uow.audit.record(
                "note",
                note.id,
                "update",
                details={"fields": sorted(changes), "version": note.version},
            )
            if note.locked and note.title != old_title:
                self._hide_old_titles(uow, note)
            if also is not None:
                also(uow)
            uow.commit()
            return note

    def _keep_stored(self, uow: UnitOfWork, note: Note, now: Any) -> None:
        """The stored text as a version of its own, before it is written over."""
        held = uow.notes.get_version(note.id, note.version)
        if held is not None:
            kept = self._version_body(note, held)
            if kept.body == note.body and kept.title == note.title:
                uow.notes.set_version_reason(note.id, note.version, OVERWRITTEN)
                return
        note.version += 1
        body = note.body
        if note.locked:
            body = self._lock_service().seal(f"note:{note.id}@{note.version}", body, uow)
        uow.notes.add_version(
            NoteVersion(note.id, note.version, note.title, body, now, OVERWRITTEN)
        )

    def bring_up_to_date(
        self,
        note: Note,
        fresh: Fresh,
        nothing: Sequence[str] = (),
        whole: bool = True,
        then: Callable[[str], str] | None = None,
    ) -> Note:
        """A note the app wrote (``write(fresh)``) with what is new since. Text nobody touched is
        written again; in any other text every line stays and only news is added. Without news
        nothing is saved. The text before is always kept in History. ``whole=False``: ``fresh`` is
        only a choice of lines, so nothing that is there is ever written again; it was chosen just
        now, so it is compared with what the note holds now and nothing older. ``then``: a last
        step on the new text."""
        for attempt in range(3):
            note = self.get(note.id)
            if note.sealed:
                raise LockedError(f"the note “{note.title}” is locked: unlock it first")
            held = [v for v in self.versions(note.id) if v.reason in _KEPT_AS_WRITTEN]
            untouched = any(v.body == note.body for v in held if v.reason in _WHOLLY_THE_APPS)
            if untouched and whole:
                body, reason = write(fresh), REFRESHED
            else:
                before = [v.body for v in held] if whole else []
                body = add_news(note.body, fresh, before, nothing, anywhere=not whole)
                reason = ADDED
            body = then(body) if then else body
            if body == note.body:
                return note
            try:
                return self.update(
                    note.id, {"body": body}, force_snapshot=True, base_rev=note.rev, reason=reason
                )
            except ConflictError:  # typed in between: look at the newer text
                if attempt == 2:
                    raise
        return note

    def rewrite_in(self, uow: UnitOfWork, note: Note, body: str, reason: str) -> int:
        """A new text as one step of a larger transaction (the caller commits; ``note`` is open).
        The text before is kept as a version of its own: its number is returned."""
        now = self._clock.now()
        held = uow.notes.get_version(note.id, note.version)
        if held is None or self._version_body(note, held).body != note.body:
            note.version += held is not None  # that version is an older text: it stays
            if note.locked:
                self._save_locked(uow, note, note.updated_at)
            else:
                uow.notes.add_version(_snapshot(note, note.updated_at))
        before = note.version
        note.body = body
        note.version += 1
        note.last_snapshot_at = note.updated_at = now
        note.rev += 1
        Note.__post_init__(note)  # the size limits
        uow.notes.update(note)
        if note.locked:
            self._save_locked(uow, note, now, reason)
        else:
            uow.notes.add_version(_snapshot(note, now, reason))
            _index_links(uow, note)
        return before

    def keep_box_history(self, uow: UnitOfWork, note: Note, meeting_id: str, current: str) -> None:
        """For a note that is locked, or is being locked: earlier texts of its meeting's small box
        (other than ``current``) are kept as a version of the note, and their words leave the
        meeting's history. In the caller's transaction."""
        earlier: dict[str, str] = {}  # text -> the day it was saved
        for at, text in uow.audit.meeting_texts(meeting_id):
            if (was := closed_box(text)) and was != current:
                earlier.setdefault(was, at.astimezone().date().isoformat())
        if earlier:
            body = note.body
            kept = [body.rstrip("\n"), closer(body), "Earlier texts of the meeting's notes box:"]
            kept += [f"{day}:\n\n{text}" for text, day in earlier.items()]
            self.rewrite_in(uow, note, "\n\n".join(x for x in kept if x), "earlier meeting box")
            self.rewrite_in(uow, note, body, "earlier meeting box")
        uow.audit.forget_meeting_texts(meeting_id)
        uow.wipe()

    def version_in(self, uow: UnitOfWork, note: Note, version: int) -> str:
        """The text of a version, in the caller's transaction."""
        held = uow.notes.get_version(note.id, version)
        if held is None:
            raise NotFoundError("note version", f"{note.id}@{version}")
        return self._version_body(note, held).body

    def versions(self, note_id: str) -> list[NoteVersion]:
        with self._uow.read() as uow:
            note = _require_note(uow, note_id)
            return [self._version_body(note, v) for v in uow.notes.versions(note_id)]

    def get_version(self, note_id: str, version: int) -> NoteVersion:
        with self._uow.read() as uow:
            note = _require_note(uow, note_id)
            found = uow.notes.get_version(note_id, version)
            if found is None:
                raise NotFoundError("note version", f"{note_id}@{version}")
            return self._version_body(note, found)

    def restore(self, note_id: str, version: int) -> Note:
        """Restoring creates a *new* version; history is append-only."""
        old = self.get_version(note_id, version)
        return self.update(
            note_id, {"title": old.title, "body": old.body}, force_snapshot=True, reason="restored"
        )

    def delete(self, note_id: str, *, only_if_empty: bool = False) -> bool:
        """Move a note to the trash, where it stays until you empty it. With ``only_if_empty`` a
        note that has text, a title, tags or a star by now is left alone (the "New" note nobody
        used): False."""
        now = self._clock.now()
        with self._uow() as uow:
            note = _require_note(uow, note_id)
            if only_if_empty and (
                note.body.strip() or note.title != "Untitled" or note.tags or note.starred
                or note.locked or note.version > 1
                or uow.note_properties.values(note_id)  # a value is something written
            ):  # fmt: skip
                return False
            if note.locked:
                self._lock_service().key()  # deleting locked content needs the password too
            uow.notes.trash(note_id, now)
            # which note a drawing comes from outlives the trash: a restored note has it again
            drawings = [
                k
                for k in uow.links.for_entity(EntityType.NOTE, note_id)
                if k.target_type is EntityType.BOARD
            ]
            uow.links.delete_for_entity(EntityType.NOTE, note_id)
            for link in drawings:
                uow.links.add(link)
            uow.audit.record("note", note_id, "delete", details={"title": note.title})
            uow.commit()
            return True

    def trashed(
        self, limit: int = 50, offset: int = 0, ids: list[str] | None = None
    ) -> list[dict[str, Any]]:
        with self._uow.read() as uow:
            rows = uow.notes.trashed(limit, offset, ids)
            return [{"id": i, "title": t, "deleted_at": d, "locked": k} for i, t, d, k in rows]

    def trash_count(self) -> int:
        with self._uow.read() as uow:
            return uow.notes.trash_count()

    def restore_deleted(self, note_id: str) -> Note:
        """Bring a deleted note back (same id, with its history and links)."""
        with self._uow() as uow:
            made = uow.note_properties.trashed_made(note_id)
            if not uow.notes.untrash(note_id):
                raise NotFoundError("deleted note", note_id)
            note = _require_note(uow, note_id)
            came_back(uow, self._locks, note_id, note.locked, made)
            if not note.locked:
                _index_links(uow, note)
            name_taken(uow, note.title, note.id)
            uow.audit.record("note", note_id, "restore", details={"title": note.title})
            uow.commit()
            return self._visible(uow, note)

    def purge_deleted(self, note_id: str, deleted_at: str | None = None) -> None:
        """Delete one trashed note for good; ``deleted_at``: the stamp the list showed (409 when
        it was restored and deleted again since)."""
        with self._uow() as uow:
            found = uow.notes.trashed(1, 0, [note_id])
            if not found:
                raise NotFoundError("deleted note", note_id)
            require_same_stamp(note_id, found[0][2], deleted_at)
            uow.notes.purge_trash(note_id)
            purged(uow, [note_id])
            uow.wipe()
            uow.commit()

    def empty_trash(self, until: str, expect: int) -> dict[str, int]:
        """Remove the notes the trash list showed (see ``application.trash``): deleted at or
        before ``until``, only if there are still ``expect`` of them; later ones are kept."""
        with self._uow() as uow:
            plan = plan_empty(uow.notes.trash_stamps(), until, expect)
            uow.notes.purge_ids(plan.delete)
            if plan.delete:
                purged(uow, plan.delete)
                uow.audit.record("note", "trash", "empty", details={"removed": len(plan.delete)})
                uow.wipe()
            uow.commit()
            return {"removed": len(plan.delete), "skipped": len(plan.skipped)}

    # ------------------------------------------------- pictures pasted into notes, files with them
    def _arrived(self, note_id: str, body: str) -> None:
        if self._pictures is not None:
            self._pictures.arrived(pictures_in(body), note_id)

    def save_attachment(self, data: bytes, note_id: str | None = None, upload: str = "") -> str:
        """Store a picture for notes (content-addressed, type from the bytes); its file name.
        For a locked note (``note_id``) it is never written in the open."""
        if not data:
            raise ValidationError("that file is empty")
        if len(data) > MAX_IMAGE:
            raise ValidationError("images up to 10 MB are supported")
        return self._store(image_ext(data), data, note_id, upload)

    def save_file(self, filename: str, data: bytes, note_id: str | None = None) -> str:
        """Keep any file with a note, stored like a picture; its stored name. The person's name
        for it is in the note's text only, so a locked note hides that too."""
        if not data:
            raise ValidationError("that file is empty")
        if len(data) > MAX_FILE_BYTES:
            raise ValidationError("files up to 50 MB can be kept with a note")
        ext = file_ext(filename)
        if ext[1:] in MIME and not _is_a(ext, data):
            ext = ".bin"  # a picture ending only for that picture: nothing else is sent as one
        return self._store(ext, data, note_id)

    def _store(self, ext: str, data: bytes, note_id: str | None, upload: str = "") -> str:
        if self._pictures is None:
            raise ValidationError("file storage is not available")
        name = f"{hashlib.sha256(data).hexdigest()}{ext}"
        locked = bool(note_id) and self.get(note_id or "").locked
        stored = Picture(FOLDERS["notes"], name)
        self._pictures.add(stored, data, locked, note_id or "", upload)
        return name

    def attachment(self, name: str) -> tuple[bytes, str, bool]:
        """The picture or file, its type, and whether it is a locked one."""
        if self._pictures is None or not FILE_NAME.fullmatch(name):
            raise NotFoundError("file", name)
        data, locked = self._pictures.read(Picture(FOLDERS["notes"], name))
        return data, MIME.get(name.rsplit(".", 1)[1], "application/octet-stream"), locked

    def journal_for(self, day: date, create: bool = False) -> Note | None:
        with self._uow.read() as uow:
            existing = uow.notes.find_daily_journal(day)
        if existing is not None or not create:
            return existing
        title = f"Journal · {day.strftime('%A')}, {day.strftime('%B')} {day.day}"
        return self.create(title=title, kind=NoteKind.JOURNAL, note_date=day)

    # ------------------------------------------------------------ [[wikilinks]]
    def _propagate_rename(self, uow: UnitOfWork, note: Note, old_title: str, now: Any) -> int:
        """Obsidian-style: links to the old title now point at the new one.

        Skipped when another note still carries the old title (the links stay
        valid for it). Every changed note gets a new version, so it is undoable.
        """
        new_key = title_key(note.title)
        others = {title_key(t) for i, t, _, _ in uow.notes.titles() if i != note.id}
        kept = KeptLinks(uow)
        kept.taken(note.title, note.id)
        # the title it had, and names links still have from a rename they could not follow (only
        # in the sources that meant this note then). None: every source
        earlier = kept.of(note.id)
        names: dict[str, set[str] | None] = dict(earlier)
        names[old_title] = None
        # a name another note has by now: links with it are that note's
        names = {n: ids for n, ids in names.items() if title_key(n) not in others | {new_key}}
        why = "unlinkable" if not linkable(note.title) else "taken" if new_key in others else ""
        if why:  # rewriting would break the links, or merge them with another note's
            held: dict[str, set[str]] = {}
            for name, only in names.items():
                linking = set(uow.notes.sources_linking(title_key(name)))
                if linking if only is None else linking & only:
                    note.links_why = why
                if not note.locked:  # a locked note shows its present title only
                    held[name] = linking - kept.doubtful() if only is None else linking & only
            kept.keep(note.id, held)
            kept.save()
            return 0
        changed = 0
        for name, only in names.items():
            for source_id in uow.notes.sources_linking(title_key(name)):
                if only is not None and source_id not in only:
                    continue
                src = note if source_id == note.id else uow.notes.get(source_id)
                if src is None or src.locked:
                    continue
                body, count = rename_links(src.body, name, note.title)
                if not count:
                    continue
                src.body = body
                src.version += 1
                src.last_snapshot_at = now
                src.updated_at = now
                src.rev += 1
                uow.notes.update(src)
                uow.notes.add_version(_snapshot(src, now, "link rename"))
                _index_links(uow, src, kept)
                changed += source_id != note.id
        kept.keep(note.id, {})
        kept.save()
        # locked notes keep no link index and cannot be rewritten: they may still link here
        note.links_locked = sum(1 for n in uow.notes.find(NoteQuery(limit=100_000)) if n.locked)
        if changed:
            uow.audit.record(
                "note", note.id, "rename_links", details={"from": old_title, "notes": changed}
            )
        return changed

    def follow_board_rename(self, uow: UnitOfWork, board: Board, old: str) -> None:
        """``[[board:Old]]`` follows a board's new name, in the rename's own transaction. A locked
        note keeps no link index: only the one the board was drawn in can be rewritten, while the
        lock is open. When some could not follow, the name they have is kept for them
        (``kept_links``), and the next rename takes them along. Sets ``links_left`` and
        ``links_why``."""
        new = board.title
        if title_key(old) == title_key(new):
            return
        kept = KeptLinks(uow)
        kept.taken(f"board:{new}", board.id)
        earlier = {n.removeprefix("board:"): ids for n, ids in kept.of(board.id).items()}
        names: dict[str, set[str] | None] = dict(earlier)
        names[old] = None
        # a name another board has by now: links with it are that board's
        names = {
            n: ids
            for n, ids in names.items()
            if title_key(n) != title_key(new) and not uow.boards.title_taken(n, board.id)
        }
        if not names:
            kept.save()
            return
        why = ""
        if not linkable(new):
            why = "unlinkable"
        elif uow.boards.title_taken(new, board.id):
            why = "taken"
        sources: set[str] = set()
        for name in names:
            sources.update(uow.notes.sources_linking(title_key(f"board:{name}")))
        drawn = {
            k.source_id
            for k in uow.links.for_entity(EntityType.BOARD, board.id)
            if k.source_type is EntityType.NOTE
        }
        held: dict[str, set[str]] = {n: set() for n in names}  # who goes on holding each name
        readable = self._locks is not None and self._locks.key_if_open() is not None
        unread = set(uow.notes.locked_ids())  # locked ones that may link by hand
        now = self._clock.now()
        left = 0

        def allowed(name: str, source_id: str) -> bool:
            only = names[name]
            return only is None or source_id in only or (DRAWN in only and source_id in drawn)

        def meant(name: str, source_id: str) -> bool:
            if names[name] is not None:
                return allowed(name, source_id)
            # a drawing's own note means its board; else not one that meant an earlier holder
            return not why or source_id in drawn or source_id not in kept.doubtful()

        for source_id in sorted(sources | drawn):
            note = uow.notes.get(source_id)
            if note is None:
                continue
            if note.locked:
                if source_id not in drawn:
                    continue
                if not readable:  # the note it was drawn in could not be read
                    for name in names:
                        if meant(name, source_id):
                            held[name].add(DRAWN)  # its note is locked: not named
                    continue
                unread.discard(source_id)
                note = self._open(uow, note)
            body, found = note.body, []
            for name in names:
                if not allowed(name, source_id):
                    continue
                body, count = rename_board_links(body, name, new)
                found += [name] * bool(count)
            if not found:
                continue
            if why:
                left += 1
                for name in found:
                    if meant(name, source_id):
                        held[name].add(DRAWN if note.locked else source_id)
                continue
            if body == note.body:
                continue
            note.body = body
            note.version += 1
            note.last_snapshot_at = now
            note.updated_at = now
            note.rev += 1
            uow.notes.update(note)
            if note.locked:
                self._save_locked(uow, note, now, "link rename")
            else:
                uow.notes.add_version(_snapshot(note, now, "link rename"))
                _index_links(uow, note, kept)
        kept.keep(board.id, {f"board:{n}": ids for n, ids in held.items()})
        kept.save()
        if unread and not why:
            why, left = "locked", len(unread)
        board.links_left, board.links_why = left, why if left else ""

    def data_replaced(self) -> None:
        """After a restore: an old backup may hold notes from before links and #tags were kept."""
        self._inline_ready = False
        self.ensure_link_index()
        self.ensure_note_points()

    def ensure_note_points(self) -> int:
        """Read the checklist lines of the notes written before they were kept (once, after
        migration 0044; later writes keep them up to date), and the marked lines of notes that
        have none listed (B-155). No note is changed."""
        with self._uow.read() as uow:
            if not uow.notes.index_pending() and not uow.notes.marks_unread():
                return 0
        with self._uow() as uow:
            if uow.notes.index_pending():
                count = uow.notes.build_index()
            else:
                unread = uow.notes.marks_unread()
                uow.notes.reindex(unread)
                count = len(unread)
            uow.commit()
            return count

    def title_of(self, note_id: str) -> str:
        """The note's title, also of one in the trash; "" when it is gone for good."""
        try:
            return self.get(note_id).title
        except NotFoundError:
            return next((n["title"] for n in self.trashed(ids=[note_id])), "")

    def locked_ids(self) -> list[str]:
        with self._uow.read() as uow:
            return uow.notes.locked_ids()

    def ensure_link_index(self) -> int:
        """Build the [[link]] index once for notes written before it existed."""
        with self._uow() as uow:
            if uow.notes.link_count() > 0:
                return 0
            notes = uow.notes.find(NoteQuery(limit=100_000))
            for n in notes:
                _index_links(uow, n)
            uow.commit()
            return len(notes)

    def titles(self) -> list[dict[str, str]]:
        with self._uow.read() as uow:
            return [
                {"id": i, "title": t, "kind": k, "updated_at": u}
                for i, t, k, u in uow.notes.titles()
            ]

    def connections(self, note_id: str) -> dict[str, Any]:
        """Outgoing links, backlinks (with context) and unlinked mentions of a note."""
        with self._uow.read() as uow:
            note = self._visible(uow, _require_note(uow, note_id))
            links = [
                lk for lk in uow.notes.links_from(note.id) if not lk[0].startswith(BOARD_PREFIX)
            ]  # [[board:…]] embeds are shown as board previews, not note links
            by_key = _resolver(uow) if links else {}
            outgoing = []
            for key, target, heading, alias in links:
                hit = by_key.get(key)
                outgoing.append(
                    {
                        "title": hit[1] if hit else target,
                        "note_id": hit[0] if hit else None,
                        "heading": heading,
                        "alias": alias,
                    }
                )
            key = title_key(note.title)
            linking = {t.id: t for t in uow.notes.linking_texts(key) if t.id != note.id}
            candidates = [
                t
                for t in uow.notes.mention_candidates(note.title)
                if t.id != note.id and t.id not in linking
            ]
            # pages of reviews and dialogues are not collected by what they name
            pages = uow.dialogues.pages()
            linking = {i: t for i, t in linking.items() if i not in pages}
            candidates = [t for t in candidates if t.id not in pages]
        # the rest is text work: the database is free again
        backlinks: list[dict[str, Any]] = []
        for src in linking.values():
            snips = [
                snippet(src.body, lk.start, lk.end) for lk in parse_links(src.body) if lk.key == key
            ][:3]
            backlinks.append({"note_id": src.id, "title": src.title, "snippets": snips})
        backlinks.sort(key=lambda b: str(b["title"]).casefold())
        mentions = mention_finder(note.title)
        found = [(t, spans) for t in candidates if (spans := mentions(t.body))]
        found.sort(key=lambda f: (-len(f[1]), f[0].title.casefold()))
        return {
            "outgoing": outgoing,
            "backlinks": backlinks,
            "unlinked": [
                {
                    "note_id": t.id,
                    "title": t.title,
                    "count": len(spans),
                    "snippets": [snippet(t.body, a, b) for a, b in spans[:2]],
                }
                for t, spans in found[:30]
            ],
            "outline": [{"level": lv, "text": tx} for lv, tx in headings(note.body)],
        }

    def link_mention(self, note_id: str, source_id: str) -> Note:
        """Turn the first unlinked mention of this note's title in ``source_id`` into a link."""
        target = self.get(note_id)
        source = self.get(source_id)
        if source.locked:
            raise LockedError("that note is locked")
        body = link_first_mention(source.body, target.title)
        if body is None:
            raise ValidationError(f"no unlinked mention of “{target.title}” in that note")
        return self.update(
            source_id, {"body": body}, force_snapshot=True, reason="linked a mention"
        )

    def graph(self, note_id: str | None = None, depth: int = 1) -> dict[str, Any]:
        """Nodes and edges of the note graph — all notes, or ``depth`` steps around one."""
        with self._uow.read() as uow:
            by_key = _resolver(uow)
            info = {i: (t, k) for i, t, k, _ in uow.notes.titles()}
            edges: set[tuple[str, str]] = set()
            ghosts: dict[str, str] = {}
            pages = uow.dialogues.pages()
            for source_id, key in uow.notes.all_links():
                if source_id in pages or key.startswith(BOARD_PREFIX):
                    continue
                hit = by_key.get(key)
                if hit:
                    if hit[0] != source_id:
                        edges.add((source_id, hit[0]))
                else:
                    gid = f"ghost:{key}"
                    ghosts.setdefault(gid, key)
                    edges.add((source_id, gid))
            if note_id is not None:
                _require_note(uow, note_id)
                keep = {note_id}
                for _ in range(max(1, min(depth, 3))):
                    keep |= {b for a, b in edges if a in keep} | {a for a, b in edges if b in keep}
                edges = {(a, b) for a, b in edges if a in keep and b in keep}
                ids = keep
            else:
                ids = set(info) | {b for _, b in edges}
            degree: dict[str, int] = {}
            for a, b in edges:
                degree[a] = degree.get(a, 0) + 1
                degree[b] = degree.get(b, 0) + 1
            nodes = []
            for nid in ids:
                if nid in info:
                    title, kind = info[nid]
                    nodes.append({"id": nid, "title": title, "kind": kind, "ghost": False})
                elif nid in ghosts:
                    nodes.append({"id": nid, "title": ghosts[nid], "kind": "ghost", "ghost": True})
            for n in nodes:
                n["degree"] = degree.get(str(n["id"]), 0)
            return {
                "nodes": nodes,
                "edges": [{"source": a, "target": b} for a, b in sorted(edges)],
            }

    def from_template(
        self, template_id: str, title: str = "", blanks: dict[str, str] | None = None
    ) -> Note:
        """``blanks``: the answers to the template's own blanks, asked before the note is made."""
        tpl = self.get(template_id)
        if tpl.sealed:
            raise LockedError("that template is locked — unlock it first")
        if tpl.kind != NoteKind.TEMPLATE:
            raise ValidationError("that note is not a template")
        today = self._clock.today()
        now = getattr(self._clock, "local_now", self._clock.now)()  # {{time}} is workspace time
        name = title.strip() or f"{tpl.title} {today.isoformat()}"
        with (
            self._uow.read() as uow
        ):  # [[links]] resolve by title: a second "Standup 2026-11-24" gets a suffix
            taken = {title_key(t) for _i, t, _k, _u in uow.notes.titles()}
        base, n = name, 2
        while title_key(name) in taken:
            name, n = f"{base} ({n})", n + 1
        values = {
            "date": today.isoformat(),
            "time": now.strftime("%H:%M"),
            "weekday": today.strftime("%A"),
            "title": name,
        }
        body = render_template(tpl.body, values)  # first: an answer is never filled again
        if blanks is not None:
            body = fill_outside_code(body, blanks)
        return self.create(
            title=name,
            body=body,
            tags=[t for t in tpl.tags if t != "template"],
            copy_of=tpl.id,
        )


class LinkService:
    def __init__(self, uow_factory: UnitOfWorkFactory, clock: Clock) -> None:
        self._uow = uow_factory
        self._clock = clock

    def link(
        self, source_type: EntityType, source_id: str, target_type: EntityType, target_id: str
    ) -> Link:
        if (source_type, source_id) == (target_type, target_id):
            raise ValidationError("cannot link an entity to itself")
        with self._uow() as uow:
            for etype, eid in ((source_type, source_id), (target_type, target_id)):
                _require_entity(uow, etype, eid)
            for existing in uow.links.for_entity(source_type, source_id):
                if {
                    (existing.source_type, existing.source_id),
                    (existing.target_type, existing.target_id),
                } == {
                    (source_type, source_id),
                    (target_type, target_id),
                }:
                    return existing
            link = Link(new_id(), source_type, source_id, target_type, target_id, self._clock.now())
            uow.links.add(link)
            uow.commit()
            return link

    def unlink(self, link_id: str) -> None:
        with self._uow() as uow:
            uow.links.delete(link_id)
            uow.commit()

    def links_for(self, entity_type: EntityType, entity_id: str) -> list[Link]:
        with self._uow.read() as uow:
            return uow.links.for_entity(entity_type, entity_id)


def _require_note(uow: UnitOfWork, note_id: str) -> Note:
    note = uow.notes.get(note_id)
    if note is None:
        raise NotFoundError("note", note_id)
    return note


def require_place(uow: UnitOfWork, where: Placement) -> None:
    """The project or area a note is to go to exists."""
    if where.project_id and uow.projects.get(where.project_id) is None:
        raise NotFoundError("project", where.project_id)
    if where.area_id and all(a.id != where.area_id for a in uow.note_homes.areas()):
        raise NotFoundError("area", where.area_id)


def _require_entity(uow: UnitOfWork, etype: EntityType, eid: str) -> None:
    found: object
    if etype == EntityType.TASK:
        found = uow.tasks.get(eid)
    elif etype == EntityType.NOTE:
        found = uow.notes.get(eid)
    elif etype == EntityType.PROJECT:
        found = uow.projects.get(eid)
    else:
        try:
            date.fromisoformat(eid)
            found = True
        except ValueError:
            found = None
    if found is None:
        raise NotFoundError(etype.value, eid)


def _drawings_of(uow: UnitOfWork, note_id: str) -> set[str]:
    return {
        k.target_id
        for k in uow.links.for_entity(EntityType.NOTE, note_id)
        if k.target_type is EntityType.BOARD
    }


def _index_links(uow: UnitOfWork, note: Note, kept: KeptLinks | None = None) -> None:
    """``kept``: the caller's, which it saves itself."""
    lost = uow.notes.replace_links(
        note.id,
        [(lk.key, lk.target, lk.heading, lk.alias, lk.start) for lk in parse_links(note.body)],
    )
    if lost:  # a link taken out: it follows no earlier name when it is written again
        own = kept or KeptLinks(uow)
        own.saved(note.id, lost)
        if kept is None:
            own.save()


def _resolver(uow: UnitOfWork) -> dict[str, tuple[str, str]]:
    """title key -> (note id, title); the most recently updated note wins a tie."""
    out: dict[str, tuple[str, str]] = {}
    for nid, title, _kind, _updated in uow.notes.titles():  # newest first
        out.setdefault(title_key(title), (nid, title))
    return out


def _title_label(note_id: str, version: int) -> str:
    return f"note-title:{note_id}@{version}"


def _snapshot(note: Note, at: Any, reason: str = "") -> NoteVersion:
    return NoteVersion(note.id, note.version, note.title, note.body, at, reason)


def _title_from_body(body: str) -> str:
    for line in body.splitlines():
        stripped = line.strip().lstrip("#").strip()
        if stripped:
            return stripped[:120]
    return "Untitled"
