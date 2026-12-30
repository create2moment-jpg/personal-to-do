"""Properties of notes (B-068): named fields with a type, and the values notes have for them.

A value is ``str`` (choice: the option's id; person: the person's id; date: ``YYYY-MM-DD``; text:
one line), a number or a bool. Empty is no value (``None``).

In a sealed value nothing is rewritten when a property changes between text and choice (the lock
may be shut), so ``shown`` reads a name as its option and an option id as its name.
"""

from __future__ import annotations

import math
import re
from collections.abc import Iterable, Mapping
from dataclasses import dataclass, field, replace
from datetime import date, datetime
from enum import Enum
from typing import Any

from ppos.shared.errors import ValidationError

Value = str | int | float | bool | None

MAX_PROPERTY_NAME = 60
MAX_OPTIONS = 100
MAX_TEXT = 500
MAX_NUMBER = 10**15
# the colours of text on boards and in notes (apps/web/src/lib/textFormat.ts)
OPTION_COLORS = ("gray", "red", "orange", "yellow", "green", "teal", "blue", "purple", "pink")
# keys a note's front matter has already: a property of such a name could not be exported
RESERVED = frozenset(
    ("title", "kind", "tags", "tag", "date", "created", "updated", "starred", "aliases", "alias",
     "cssclasses")
)  # fmt: skip


class PropertyType(str, Enum):
    CHOICE = "choice"
    PERSON = "person"
    DATE = "date"
    TEXT = "text"
    NUMBER = "number"
    YESNO = "yesno"


@dataclass(frozen=True)
class Option:
    id: str
    name: str
    color: str = "gray"
    gone: bool = False  # removed: offered no more, still read where a value has it
    made: bool = False  # made from a text when the type changed, not named by a person


@dataclass
class Property:
    id: str
    name: str
    type: PropertyType
    created_at: datetime
    updated_at: datetime
    options: list[Option] = field(default_factory=list)
    position: float = 0.0
    removed_at: datetime | None = None

    def option(self, ident: object) -> Option | None:
        return next((o for o in self.options if o.id == ident), None)

    def named(self, name: str) -> Option | None:
        """The option of this name: the exact one first, an offered one before a removed one."""
        key = name.casefold()
        found = [o for o in self.options if o.name.casefold() == key]
        found.sort(key=lambda o: (o.name != name, o.gone))
        return found[0] if found else None


def _one_line(text: str) -> str:
    """Without line breaks and control characters."""
    text = " ".join(text.replace("\t", " ").splitlines())
    return "".join(c for c in text if c >= " " and c != "\x7f").strip()


def property_name(name: str, others: Iterable[str]) -> str:
    name = " ".join(_one_line(name).split())
    if not name:
        raise ValidationError("a name is needed")
    if len(name) > MAX_PROPERTY_NAME:
        raise ValidationError(f"a name can have at most {MAX_PROPERTY_NAME} characters")
    if name.casefold() in RESERVED or name.casefold().startswith("ppos_"):
        raise ValidationError(f"“{name}” is a name the note uses itself: choose another")
    if name.casefold() in (o.casefold() for o in others):
        raise ValidationError(f"there is a property “{name}” already")
    return name


def option_name(name: str, options: Iterable[Option], but: str = "") -> str:
    name = " ".join(_one_line(name).split())
    if not name:
        raise ValidationError("a name is needed")
    if len(name) > MAX_TEXT:
        raise ValidationError(f"a choice can have at most {MAX_TEXT} characters")
    live = [o for o in options if not o.gone and o.id != but]
    if name.casefold() in (o.name.casefold() for o in live):
        raise ValidationError(f"there is a choice “{name}” already")
    if not but and len(live) >= MAX_OPTIONS:
        raise ValidationError(f"a property can have at most {MAX_OPTIONS} choices")
    return name


def option_color(color: str) -> str:
    if color not in OPTION_COLORS:
        raise ValidationError(f"the colour is one of {', '.join(OPTION_COLORS)}")
    return color


def clean_value(type_: PropertyType, value: object) -> Value:
    """The value as it is kept, or ValidationError. None and an empty text: no value."""
    if value is None or value == "":
        return None
    if type_ == PropertyType.YESNO:
        if isinstance(value, bool):
            return value
        raise ValidationError("yes or no")
    if type_ == PropertyType.NUMBER:
        if isinstance(value, bool) or not isinstance(value, int | float):
            raise ValidationError("that is not a number")
        if not math.isfinite(value) or abs(value) > MAX_NUMBER:
            raise ValidationError("that number is too large")
        return int(value) if float(value).is_integer() else float(value)
    if not isinstance(value, str):
        raise ValidationError("that is not a value of this property")
    if type_ == PropertyType.DATE:
        try:
            day = date.fromisoformat(value)
        except ValueError as exc:
            raise ValidationError("a date is written YYYY-MM-DD") from exc
        return day.isoformat()
    text = _one_line(value)
    if len(text) > MAX_TEXT:
        raise ValidationError(f"a text can have at most {MAX_TEXT} characters")
    return text or None


def shown(prop: Property, value: Value) -> Value:
    """A kept value as the property is now (see the module's text)."""
    if not isinstance(value, str):
        return value
    if prop.type == PropertyType.CHOICE and not prop.option(value):
        found = prop.named(value)
        return found.id if found else value
    if prop.type == PropertyType.TEXT:
        option = prop.option(value)
        return option.name if option else value
    return value


# What a sealed or trashed value takes along: a choice made from a text may leave the definition.
Made = dict[str, dict[str, list[str]]]  # property id -> option id -> [name, colour]


def made_of(props: Iterable[Property], values: Mapping[str, Value]) -> Made:
    out: Made = {}
    for prop in props:
        option = prop.option(values.get(prop.id))
        if option and option.made:
            out[prop.id] = {option.id: [option.name, option.color]}
    return out


def unpark(prop: Property, value: Value, made: Made) -> tuple[Value, Option | None]:
    """A sealed or trashed value as its property is now; with it, the choice to show it by when
    the definition has none."""
    if not isinstance(value, str):
        return value, None
    record = made.get(prop.id, {}).get(value)
    if record and not prop.option(value):
        name, color = record
        if prop.type == PropertyType.TEXT:
            return name, None
        same = next((o for o in prop.options if o.name == name), None)
        return (same.id, None) if same else (value, Option(value, name, color, True, True))
    value = shown(prop, value)
    if prop.type == PropertyType.CHOICE and isinstance(value, str) and not prop.option(value):
        return value, Option(value, value, "gray", True, True)  # sealed before it was a choice
    return value, None


def with_option(prop: Property, ident: str, **changes: Any) -> None:
    prop.options = [replace(o, **changes) if o.id == ident else o for o in prop.options]


# ------------------------------------------------------------------ front matter (YAML)
_NUMBER = re.compile(r"-?(?:0|[1-9]\d*)(?:\.\d+)?(?:e[+-]?\d+)?")
_PLAIN_KEY = re.compile(r"[^\W\d][\w -]*(?<! )")
_WORDS = ("true", "false", "yes", "no", "null", "on", "off")


def yaml_text(text: str) -> str:
    return '"' + text.replace("\\", "\\\\").replace('"', '\\"') + '"'


def yaml_key(name: str) -> str:
    plain = _PLAIN_KEY.fullmatch(name) and name.casefold() not in _WORDS
    return name if plain else yaml_text(name)


def yaml_value(prop: Property, value: Value, people: Mapping[str, str]) -> str | None:
    """The value as YAML of the right type; None when there is nothing to write."""
    value = shown(prop, value)
    if value is None:
        return None
    if isinstance(value, bool):
        return "true" if value else "false"
    if isinstance(value, int | float):
        return repr(value)
    if prop.type == PropertyType.DATE:
        return value
    if prop.type == PropertyType.PERSON:
        name = people.get(value)
        return yaml_text(name) if name else None  # a person who was removed has no name
    option = prop.option(value) if prop.type == PropertyType.CHOICE else None
    return yaml_text(option.name if option else value)


def _scalar(raw: str) -> tuple[str, bool] | None:
    """(text, was quoted) of a one-line YAML value; None for anything richer than that."""
    if raw[:1] == '"':
        if not re.fullmatch(r'"(?:\\["\\]|[^"\\])*"', raw):
            return None
        return re.sub(r'\\(["\\])', r"\1", raw[1:-1]), True
    if raw[:1] == "'":
        if not re.fullmatch(r"'(?:''|[^'])*'", raw):
            return None
        return raw[1:-1].replace("''", "'"), True
    if not raw or raw[0] in "[{|>&*!%@`#" or " #" in raw or raw.casefold() in ("null", "~"):
        return None
    return raw, False


def value_from_yaml(prop: Property, raw: str, people: Mapping[str, str]) -> Value:
    """The value a front-matter line has for this property; None when it does not fit exactly,
    and the line then stays in the text. ``people``: name (casefolded) to id."""
    found = _scalar(raw.strip())
    if found is None:
        return None
    text, quoted = found
    if prop.type == PropertyType.CHOICE:
        option = prop.named(text)
        return option.id if option and not option.gone else None
    if prop.type == PropertyType.PERSON:
        return people.get(text.casefold())
    if prop.type == PropertyType.DATE:
        return text if re.fullmatch(r"\d{4}-\d{2}-\d{2}", text) and _is_date(text) else None
    if prop.type == PropertyType.YESNO:
        words = {"true": True, "yes": True, "false": False, "no": False}
        return None if quoted else words.get(text.casefold())
    if prop.type == PropertyType.NUMBER:
        if quoted or not _NUMBER.fullmatch(text):
            return None
        number = float(text) if "." in text or "e" in text else int(text)
        # written back differently ("1.50"): the person's own way of writing it stays
        ok = math.isfinite(number) and abs(number) <= MAX_NUMBER and repr(number) == text
        return number if ok else None
    return text if _one_line(text) == text and 0 < len(text) <= MAX_TEXT else None


def _is_date(text: str) -> bool:
    try:
        date.fromisoformat(text)
    except ValueError:
        return False
    return True


# what one press on first use makes: ordinary properties, free to rename or remove
STARTERS: tuple[tuple[str, PropertyType, tuple[tuple[str, str], ...]], ...] = (
    (
        "Status",
        PropertyType.CHOICE,
        (("Not started", "gray"), ("In progress", "blue"), ("Done", "green")),
    ),
    ("Owner", PropertyType.PERSON, ()),
    ("Due", PropertyType.DATE, ()),
)
