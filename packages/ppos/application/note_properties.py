"""Properties of notes and tables of notes (B-068).

A value has its own request: it never touches the note's text, version, revision or "last changed".
The values of a locked note are one encrypted object (``note_property_seals``); the functions at
the top are what locking, unlocking and the trash do with them (``application.notes``).

Removing a property or a choice only marks it. Undo, and a note that comes back from the trash,
find it again, so no value is ever lost. A value is never written into the history of actions, and
nothing here is read by search, the assistant or the model.
"""

from __future__ import annotations

import json
from collections.abc import Iterable, Mapping
from dataclasses import dataclass
from typing import Any

from ppos.application.locking import LockService
from ppos.application.ports import NoteQuery, UnitOfWork, UnitOfWorkFactory
from ppos.domain.note_properties import (
    MAX_OPTIONS,
    OPTION_COLORS,
    STARTERS,
    Option,
    Property,
    PropertyType,
    Value,
    clean_value,
    option_color,
    option_name,
    property_name,
    shown,
    with_option,
    yaml_value,
)
from ppos.domain.notes import Note, NoteSummary
from ppos.shared.clock import Clock, new_id
from ppos.shared.errors import (
    LockedError,
    NotFoundError,
    ValidationError,
    ValueConflictError,
)

CHANGED = "this value was changed elsewhere: nothing was saved"
UNLOCK_FIRST = "locked notes may have this value: enter your password first"


def _label(note_id: str) -> str:
    return f"note-props:{note_id}"


def _sealed(uow: UnitOfWork, locks: LockService, note_id: str, values: Mapping[str, Value]) -> None:
    token = None
    if values:
        token = locks.seal(_label(note_id), json.dumps(values, ensure_ascii=False), uow)
    uow.note_properties.set_seal(note_id, token)


def _unsealed(locks: LockService, note_id: str, token: str) -> dict[str, Value]:
    return dict(json.loads(locks.open(_label(note_id), token)))


# ------------------------------------------------------------ what happens to a note
def seal_values(uow: UnitOfWork, locks: LockService, note_id: str) -> None:
    """The note is being locked: no value of it stays readable."""
    values = uow.note_properties.values(note_id)
    if values:
        _sealed(uow, locks, note_id, values)
        uow.note_properties.clear(note_id)
        uow.wipe()


def open_values(uow: UnitOfWork, locks: LockService, note_id: str) -> None:
    """The lock is being removed: the values come back."""
    token = uow.note_properties.seal(note_id)
    if token is None:
        return
    _put_plain(uow, note_id, _unsealed(locks, note_id, token))
    uow.note_properties.set_seal(note_id, None)


def _put_plain(uow: UnitOfWork, note_id: str, values: Mapping[str, Value]) -> None:
    """Values that are readable again, as their properties are now."""
    props = {p.id: p for p in uow.note_properties.properties(removed=True)}
    for ident, value in values.items():
        prop = props[ident]
        if isinstance(value, str) and prop.type == PropertyType.CHOICE and not prop.option(value):
            found = prop.named(value) or _made(prop, value)
            uow.note_properties.save(prop)
            value = found.id
        uow.note_properties.put(note_id, ident, shown(prop, value))


def _made(prop: Property, name: str) -> Option:
    """A choice made from a text that is there."""
    option = Option(new_id(), name, OPTION_COLORS[len(prop.options) % len(OPTION_COLORS)])
    prop.options.append(option)
    return option


def came_back(uow: UnitOfWork, locks: LockService | None, note_id: str, locked: bool) -> None:
    """A note out of the trash: a property or choice removed meanwhile is made again only if one
    of its values needs it."""
    props = uow.note_properties.properties(removed=True)
    token = uow.note_properties.seal(note_id) if locked else None
    if token is not None:
        if not any(p.removed_at or any(o.gone for o in p.options) for p in props):
            return  # nothing was removed, so nothing can be missing: no password needed
        if locks is None or locks.key_if_open() is None:
            raise LockedError("a property was removed meanwhile: enter your password to restore")
        values = _unsealed(locks, note_id, token)
    else:
        values = uow.note_properties.values(note_id)
    for prop in props:
        if prop.id not in values:
            continue
        value = shown(prop, values[prop.id])
        option = prop.option(value) if prop.type == PropertyType.CHOICE else None
        if option and option.gone:
            _offer(prop, option.id)
        elif not prop.removed_at:
            continue
        _revive(uow, prop)
    if token is None:
        _put_plain(uow, note_id, values)


def _offer(prop: Property, option_id: str) -> None:
    """A removed choice is offered again, under a free name."""
    option = prop.option(option_id)
    assert option is not None
    taken = {o.name.casefold() for o in prop.options if not o.gone}
    name, n = option.name, 2
    while name.casefold() in taken:
        name, n = f"{option.name} {n}", n + 1
    with_option(prop, option_id, gone=False, name=name)


def _revive(uow: UnitOfWork, prop: Property) -> None:
    """Save ``prop`` as offered; a name taken meanwhile gets a number."""
    taken = {p.name.casefold() for p in uow.note_properties.properties() if p.id != prop.id}
    name, n = prop.name, 2
    while name.casefold() in taken:
        name, n = f"{prop.name} {n}", n + 1
    prop.name, prop.removed_at = name, None
    uow.note_properties.save(prop)


@dataclass
class NoteValues:
    locked: bool
    sealed: bool  # locked and the lock is shut: the values are not read
    values: dict[str, Value]


@dataclass
class TableRow:
    note: NoteSummary
    sealed: bool
    values: dict[str, Value]


class NotePropertyService:
    def __init__(self, uow_factory: UnitOfWorkFactory, clock: Clock, locks: LockService) -> None:
        self._uow = uow_factory
        self._clock = clock
        self._locks = locks

    # ------------------------------------------------------------ definitions
    def properties(self) -> list[Property]:
        with self._uow.read() as uow:
            return uow.note_properties.properties()

    def add(
        self, name: str, type_: PropertyType, options: Iterable[tuple[str, str]] = ()
    ) -> Property:
        with self._uow() as uow:
            prop = self._add(uow, name, type_, options)
            uow.commit()
            return prop

    def _add(
        self, uow: UnitOfWork, name: str, type_: PropertyType, options: Iterable[tuple[str, str]]
    ) -> Property:
        have = uow.note_properties.properties()
        now = self._clock.now()
        prop = Property(
            new_id(),
            property_name(name, (p.name for p in have)),
            type_,
            now,
            now,
            position=max((p.position for p in have), default=0.0) + 1,
        )
        if type_ == PropertyType.CHOICE:
            for text, color in options:
                prop.options.append(
                    Option(new_id(), option_name(text, prop.options), option_color(color))
                )
        uow.note_properties.save(prop)
        uow.audit.record("note_property", prop.id, "create", details={"name": prop.name})
        return prop

    def starters(self) -> list[Property]:
        """Status, Owner and Due, in one press; one that is there by name is left alone."""
        with self._uow() as uow:
            have = {p.name.casefold() for p in uow.note_properties.properties()}
            made = [
                self._add(uow, name, type_, options)
                for name, type_, options in STARTERS
                if name.casefold() not in have
            ]
            uow.commit()
            return made

    def update(
        self,
        property_id: str,
        name: str | None = None,
        type_: PropertyType | None = None,
        position: float | None = None,
    ) -> Property:
        with self._uow() as uow:
            prop = self._property(uow, property_id)
            if name is not None:
                others = (p.name for p in uow.note_properties.properties() if p.id != prop.id)
                prop.name = property_name(name, others)
            if position is not None:
                prop.position = position
            if type_ is not None and type_ != prop.type:
                self._change_type(uow, prop, type_)
            self._save(uow, prop, "update")
            uow.commit()
            return prop

    def _change_type(self, uow: UnitOfWork, prop: Property, to: PropertyType) -> None:
        """Text and choice turn into each other; other types change while no note has a value.
        Sealed values and those in the trash are not rewritten: ``shown`` reads them."""
        repo = uow.note_properties
        if {prop.type, to} != {PropertyType.TEXT, PropertyType.CHOICE}:
            trash = repo.trashed()
            sealed_trash = [(i, s) for i, _v, s in trash if s]
            if (
                self._holders(uow, prop.id)
                or any(prop.id in v for _i, v, _s in trash)
                or any(prop.id in _unsealed(self._locks, i, s) for i, s in sealed_trash)
            ):
                raise ValidationError(
                    "notes have a value for this property (also count those in the trash): "
                    "the type can change only between text and choice"
                )
        elif to == PropertyType.CHOICE:
            values = repo.having(prop.id)
            for note_id, value in values.items():
                text = str(value)
                option = prop.named(text)
                if option is None or option.name != text:
                    option = _made(prop, text)
                    with_option(prop, option.id, made=True)
                with_option(prop, option.id, gone=False)
                repo.put(note_id, prop.id, option.id)
            if sum(not o.gone for o in prop.options) > MAX_OPTIONS:
                raise ValidationError(f"there are more than {MAX_OPTIONS} different texts")
        else:
            for note_id, value in repo.having(prop.id).items():
                repo.put(note_id, prop.id, shown_as_text(prop, value))
            self._drop_made(uow, prop)
        prop.type = to

    def _drop_made(self, uow: UnitOfWork, prop: Property) -> None:
        """Back to text: the choices that were only made from texts go, so that no text stays
        behind in the definition. One that a sealed or trashed value may mean stays."""
        repo = uow.note_properties
        trash = repo.trashed()
        seals = {**repo.seals(), **{i: s for i, _v, s in trash if s}}
        if seals and self._locks.key_if_open() is None:
            return
        used = {v.get(prop.id) for _i, v, _s in trash}
        used |= {_unsealed(self._locks, i, s).get(prop.id) for i, s in seals.items()}
        prop.options = [o for o in prop.options if not o.made or o.id in used]

    def use(self, property_id: str) -> int:
        """In how many notes it has a value."""
        with self._uow.read() as uow:
            self._property(uow, property_id)
            return len(self._holders(uow, property_id))

    def remove(self, property_id: str) -> int:
        with self._uow() as uow:
            prop = self._property(uow, property_id)
            count = len(self._holders(uow, prop.id))
            prop.removed_at = self._clock.now()
            self._save(uow, prop, "delete")
            uow.commit()
            return count

    def restore(self, property_id: str) -> Property:
        """Undo of ``remove``: the values were never taken away."""
        with self._uow() as uow:
            prop = next(
                (p for p in uow.note_properties.properties(removed=True) if p.id == property_id),
                None,
            )
            if prop is None:
                raise NotFoundError("property", property_id)
            if prop.removed_at:
                _revive(uow, prop)
                uow.audit.record("note_property", prop.id, "restore", details={"name": prop.name})
                uow.commit()
            return prop

    # ------------------------------------------------------------ choices
    def add_option(self, property_id: str, name: str, color: str) -> Property:
        with self._uow() as uow:
            prop = self._choice(uow, property_id)
            name = option_name(name, prop.options)
            prop.options.append(Option(new_id(), name, option_color(color)))
            self._save(uow, prop, "update")
            uow.commit()
            return prop

    def update_option(
        self, property_id: str, option_id: str, name: str | None, color: str | None
    ) -> Property:
        with self._uow() as uow:
            prop = self._choice(uow, property_id)
            if prop.option(option_id) is None:
                raise NotFoundError("choice", option_id)
            if name is not None:
                name = option_name(name, prop.options, but=option_id)
                with_option(prop, option_id, name=name, made=False)
            if color is not None:
                with_option(prop, option_id, color=option_color(color))
            self._save(uow, prop, "update")
            uow.commit()
            return prop

    def remove_option(
        self, property_id: str, option_id: str, replace_with: str | None
    ) -> tuple[Property, list[str]]:
        """The notes that had it get ``replace_with`` (or no value). Returns them, for Undo."""
        with self._uow() as uow:
            prop = self._choice(uow, property_id)
            if prop.option(option_id) is None:
                raise NotFoundError("choice", option_id)
            if replace_with is not None:
                other = prop.option(replace_with)
                if other is None or other.gone or replace_with == option_id:
                    raise ValidationError("choose another choice to take its place, or none")
            changed = [
                note_id
                for note_id, value in self._holders(uow, prop.id).items()
                if shown(prop, value) == option_id
            ]
            for note_id in changed:
                self._set_holder(uow, note_id, prop.id, replace_with)
            with_option(prop, option_id, gone=True)
            self._save(uow, prop, "update")
            uow.commit()
            return prop, changed

    def restore_option(
        self, property_id: str, option_id: str, notes: list[str], replaced_with: str | None
    ) -> Property:
        """Undo of ``remove_option``. A note whose value was changed since keeps that."""
        with self._uow() as uow:
            prop = self._choice(uow, property_id)
            if prop.option(option_id) is None:
                raise NotFoundError("choice", option_id)
            _offer(prop, option_id)
            for note_id in notes:
                note = uow.notes.get(note_id)
                if note is None:
                    continue
                values = self._read(uow, note)
                if shown(prop, values.get(prop.id)) == replaced_with:
                    self._set_holder(uow, note_id, prop.id, option_id)
            self._save(uow, prop, "update")
            uow.commit()
            return prop

    # ------------------------------------------------------------ values
    def values(self, note_id: str) -> NoteValues:
        with self._uow.read() as uow:
            note = uow.notes.get(note_id)
            if note is None:
                raise NotFoundError("note", note_id)
            if note.locked and self._locks.key_if_open() is None:
                return NoteValues(True, True, {})
            props = {p.id: p for p in uow.note_properties.properties()}
            return NoteValues(note.locked, False, _visible(props, self._read(uow, note)))

    def set(
        self, note_id: str, property_id: str, value: object, was: object, undo: bool = False
    ) -> Value:
        """Put ``value`` in place of ``was``. When the note has something else by now nothing is
        written (``ValueConflictError`` with what it has). ``undo``: the value was there before,
        so a choice or person that is gone meanwhile is accepted."""
        with self._uow() as uow:
            note = uow.notes.get(note_id)
            if note is None:
                raise NotFoundError("note", note_id)
            if note.locked:
                self._locks.key()
            prop = self._property(uow, property_id)
            current = shown(prop, self._read(uow, note).get(prop.id))
            new = clean_value(prop.type, value)
            try:
                old = shown(prop, clean_value(prop.type, was))
            except ValidationError:
                old = was  # type: ignore[assignment]  # never what is there: a conflict
            if new == current:  # also a repeated request whose answer was lost
                return current
            if old != current:
                raise ValueConflictError(CHANGED, current)
            if new is not None:
                self._accept(uow, prop, new, undo)
            values = self._read(uow, note)
            if note.locked:
                values.pop(prop.id, None)
                if new is not None:
                    values[prop.id] = new
                _sealed(uow, self._locks, note.id, values)
            else:
                uow.note_properties.put(note.id, prop.id, new)
            uow.commit()
            return new

    def _accept(self, uow: UnitOfWork, prop: Property, value: Value, undo: bool) -> None:
        if prop.type == PropertyType.CHOICE:
            option = prop.option(value)
            if option and option.gone and undo:
                _offer(prop, option.id)
                uow.note_properties.save(prop)
            elif not undo and (option is None or option.gone):
                raise ValidationError("that choice does not exist any more")
        elif prop.type == PropertyType.PERSON and not undo and uow.people.get(str(value)) is None:
            raise NotFoundError("person", str(value))

    # ------------------------------------------------------------ tables
    def table(self, query: NoteQuery) -> list[TableRow]:
        """The notes of a place with their values. A locked note's only while the lock is open."""
        with self._uow.read() as uow:
            notes = uow.notes.page(query)
            props = {p.id: p for p in uow.note_properties.properties()}
            plain = uow.note_properties.values_of(n.id for n in notes)
            seals = uow.note_properties.seals()
            is_open = self._locks.key_if_open() is not None
            rows = []
            for n in notes:
                sealed = n.locked and not is_open
                values = plain.get(n.id, {})
                if n.locked and is_open and n.id in seals:
                    values = _unsealed(self._locks, n.id, seals[n.id])
                rows.append(TableRow(n, sealed, {} if sealed else _visible(props, values)))
            return rows

    def tables(self) -> dict[str, dict[str, Any]]:
        with self._uow.read() as uow:
            return uow.note_properties.tables()

    def set_table(self, place: str, settings: dict[str, Any]) -> None:
        with self._uow() as uow:
            uow.note_properties.set_table(place, settings, self._clock.now())
            uow.commit()

    # ------------------------------------------------------------ export and import
    def written(self, note: Note) -> list[tuple[str, str]]:
        """(property name, value as YAML) of a note; a locked one needs the lock open."""
        with self._uow.read() as uow:
            values = self._read(uow, note)
            if not values:
                return []
            people = {p.id: p.name for p in uow.people.find()}
            out = []
            for prop in uow.note_properties.properties():
                text = yaml_value(prop, values.get(prop.id), people)
                if text is not None:
                    out.append((prop.name, text))
            return out

    def export_rows(self, include_locked: bool) -> tuple[list[str], list[list[Any]]]:
        """For Export everything: "Note" and a column per property, a row per note with a value."""
        with self._uow.read() as uow:
            props = uow.note_properties.properties()
            people = {p.id: p.name for p in uow.people.find()}
            titles = {i: t for i, t, _k, _u in uow.notes.titles()}
            locked = set(uow.notes.locked_ids())
            values = uow.note_properties.values_of(titles.keys() - locked)
            if include_locked:
                for note_id, token in uow.note_properties.seals().items():
                    values[note_id] = _unsealed(self._locks, note_id, token)
            rows = []
            for note_id in sorted(titles, key=lambda i: (titles[i].casefold(), i)):
                mine = _visible({p.id: p for p in props}, values.get(note_id, {}))
                if mine:
                    cells = (_cell(p, mine.get(p.id), people) for p in props)
                    rows.append([titles[note_id], *cells])
            return ["Note", *(p.name for p in props)], rows

    # ------------------------------------------------------------ helpers
    def _read(self, uow: UnitOfWork, note: Note) -> dict[str, Value]:
        if not note.locked:
            return uow.note_properties.values(note.id)
        token = uow.note_properties.seal(note.id)
        return _unsealed(self._locks, note.id, token) if token else {}

    def _holders(self, uow: UnitOfWork, property_id: str) -> dict[str, Value]:
        """note id -> value of every note that has one. Locked notes can only be asked while the
        lock is open: 423 otherwise, so no count and no change ever leaves them out."""
        out = uow.note_properties.having(property_id)
        for note_id, token in uow.note_properties.seals().items():
            if self._locks.key_if_open() is None:
                raise LockedError(UNLOCK_FIRST)
            value = _unsealed(self._locks, note_id, token).get(property_id)
            if value is not None:
                out[note_id] = value
        return out

    def _set_holder(self, uow: UnitOfWork, note_id: str, property_id: str, value: Value) -> None:
        token = uow.note_properties.seal(note_id)
        if token is None:
            uow.note_properties.put(note_id, property_id, value)
            return
        values = _unsealed(self._locks, note_id, token)
        values.pop(property_id, None)
        if value is not None:
            values[property_id] = value
        _sealed(uow, self._locks, note_id, values)

    def _property(self, uow: UnitOfWork, property_id: str) -> Property:
        found = next((p for p in uow.note_properties.properties() if p.id == property_id), None)
        if found is None:
            raise NotFoundError("property", property_id)
        return found

    def _choice(self, uow: UnitOfWork, property_id: str) -> Property:
        prop = self._property(uow, property_id)
        if prop.type != PropertyType.CHOICE:
            raise ValidationError("this property has no choices")
        return prop

    def _save(self, uow: UnitOfWork, prop: Property, action: str) -> None:
        prop.updated_at = self._clock.now()
        uow.note_properties.save(prop)
        uow.audit.record("note_property", prop.id, action, details={"name": prop.name})


def shown_as_text(prop: Property, value: Value) -> str:
    option = prop.option(value)
    return option.name if option else str(value)


def _visible(props: Mapping[str, Property], values: Mapping[str, Value]) -> dict[str, Value]:
    return {i: shown(props[i], v) for i, v in values.items() if i in props}


def _cell(prop: Property, value: Value, people: Mapping[str, str]) -> Any:
    if value is None:
        return ""
    if prop.type == PropertyType.PERSON:
        return people.get(str(value), "")
    if prop.type == PropertyType.CHOICE:
        return shown_as_text(prop, value)
    return value
