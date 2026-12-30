from __future__ import annotations

from datetime import datetime, timezone

import pytest

from ppos.domain.note_properties import (
    Option,
    Property,
    PropertyType,
    clean_value,
    property_name,
    shown,
    value_from_yaml,
    yaml_key,
    yaml_value,
)
from ppos.shared.errors import ValidationError

AT = datetime(2026, 1, 1, tzinfo=timezone.utc)
PEOPLE = {"p1": "Ada Byron"}
BY_NAME = {"ada byron": "p1"}


def _prop(type_: PropertyType, *options: Option) -> Property:
    return Property("x", "Name", type_, AT, AT, list(options))


@pytest.mark.parametrize(
    ("type_", "value", "kept"),
    [
        (PropertyType.TEXT, "  two\nlines  ", "two lines"),
        (PropertyType.TEXT, "   ", None),
        (PropertyType.NUMBER, 3.0, 3),
        (PropertyType.NUMBER, -1.5, -1.5),
        (PropertyType.DATE, "2026-03-01", "2026-03-01"),
        (PropertyType.YESNO, False, False),
    ],
)
def test_values_are_cleaned(type_: PropertyType, value: object, kept: object) -> None:
    assert clean_value(type_, value) == kept


@pytest.mark.parametrize(
    ("type_", "value"),
    [
        (PropertyType.NUMBER, "3"),
        (PropertyType.NUMBER, True),
        (PropertyType.NUMBER, float("nan")),
        (PropertyType.DATE, "1.3.2026"),
        (PropertyType.YESNO, "yes"),
        (PropertyType.TEXT, "x" * 501),
    ],
)
def test_values_of_the_wrong_kind_are_refused(type_: PropertyType, value: object) -> None:
    with pytest.raises(ValidationError):
        clean_value(type_, value)


def test_names_the_note_uses_itself_are_refused() -> None:
    for name in ("Date", "tags", "ppos_id", "  "):
        with pytest.raises(ValidationError):
            property_name(name, [])
    with pytest.raises(ValidationError):
        property_name("STATUS", ["Status"])


def test_a_value_comes_back_from_its_yaml() -> None:
    choice = _prop(PropertyType.CHOICE, Option("o1", 'In "progress": #1'))
    cases = [
        (choice, "o1"),
        (_prop(PropertyType.TEXT), 'a: "b" \\ #c'),
        (_prop(PropertyType.TEXT), "ends in \\"),
        (_prop(PropertyType.NUMBER), 12),
        (_prop(PropertyType.NUMBER), -0.25),
        (_prop(PropertyType.DATE), "2026-12-30"),
        (_prop(PropertyType.YESNO), True),
        (_prop(PropertyType.PERSON), "p1"),
    ]
    for prop, value in cases:
        written = yaml_value(prop, value, PEOPLE)
        assert written is not None
        assert value_from_yaml(prop, written, BY_NAME) == value, written


@pytest.mark.parametrize(
    ("type_", "raw"),
    [
        (PropertyType.NUMBER, "007"),
        (PropertyType.NUMBER, "1.50"),
        (PropertyType.NUMBER, '"5"'),
        (PropertyType.TEXT, "value # a comment"),
        (PropertyType.TEXT, "[a, b]"),
        (PropertyType.TEXT, "|"),
        (PropertyType.DATE, "2026-02-30"),
        (PropertyType.CHOICE, "Unknown"),
        (PropertyType.PERSON, "Nobody"),
    ],
)
def test_what_does_not_fit_exactly_is_no_value(type_: PropertyType, raw: str) -> None:
    assert value_from_yaml(_prop(type_, Option("o1", "Done")), raw, BY_NAME) is None


def test_names_and_ids_read_as_the_property_is_now() -> None:
    option = Option("o1", "Done")
    assert shown(_prop(PropertyType.CHOICE, option), "done") == "o1"
    assert shown(_prop(PropertyType.TEXT, option), "o1") == "Done"
    assert yaml_key("Due date") == "Due date"
    assert yaml_key("a: b") == '"a: b"' and yaml_key("yes") == '"yes"'
