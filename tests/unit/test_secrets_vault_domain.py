"""Vault rules and document format. All names and values are made up."""

from __future__ import annotations

import json
import random
from dataclasses import replace
from datetime import datetime, timedelta, timezone

import pytest

from ppos.domain import secrets_vault as v
from ppos.domain.secret_generator import (
    GROUPS,
    LOOK_ALIKES,
    _count,
    random_password,
    random_words,
)
from ppos.domain.wordlist import WORDS
from ppos.shared.errors import ConflictError, NotFoundError, ValidationError

NOW = datetime(2026, 12, 1, 9, 0, tzinfo=timezone.utc)
MARK = "MARKER-7f3a"
LOGIN = v.Content(
    title="Example Shop " + MARK,
    username="sam " + MARK,
    secret="s3cret " + MARK,
    url="https://shop.example/" + MARK,
    notes="note " + MARK,
    fields=(
        v.CustomField("f1", "PIN " + MARK, "0000 " + MARK),
        v.CustomField("f2", "Shelf", "B", False),
    ),
)


def doc_with(content: v.Content = LOGIN) -> v.VaultDoc:
    return v.add_entry(v.new_doc("v1", "s1", NOW), "e1", v.EntryKind.LOGIN, content, NOW)


# ------------------------------------------------------------------ round trips
TRICKY = [
    "",
    " ",
    "\n",
    "\r\n",
    "\t",
    "\x00",
    '"',
    "\\",
    "ä",
    "a\u0308",
    "語",
    "🔑",
    "\u202e",
    "\u2028",
    "'",
    "</s>",
]


def random_text(rng: random.Random) -> str:
    parts = [
        rng.choice(TRICKY)
        if rng.random() < 0.5
        else chr(rng.choice([*range(32, 0xD800), *range(0xE000, 0x11000)]))
        for _ in range(rng.randrange(0, 12))
    ]
    return "".join(parts)


def random_doc(rng: random.Random) -> v.VaultDoc:
    def content() -> v.Content:
        fields = tuple(
            v.CustomField(f"f{i}", "n" + random_text(rng), random_text(rng), rng.random() < 0.5)
            for i in range(rng.randrange(0, 4))
        )
        texts = [random_text(rng) for _ in range(4)]
        return v.Content("t" + random_text(rng), *texts, fields=fields)

    doc = v.new_doc("v", "s0", NOW)
    for i in range(rng.randrange(0, 6)):
        doc = v.add_entry(doc, f"e{i}", rng.choice(list(v.EntryKind)), content(), NOW)
        for _ in range(rng.randrange(0, 4)):
            c, e = content(), v.find(doc, f"e{i}")
            fields = tuple(v.FieldChange(f.id, f.name, f.value, f.hidden) for f in c.fields)
            changes = v.Changes(c.title, c.username, c.secret, c.url, c.notes, fields)
            doc = v.update_entry(
                doc, e.id, e.revision, changes, NOW + timedelta(microseconds=rng.randrange(9**9))
            )
        if rng.random() < 0.3:
            doc = v.delete_entry(doc, f"e{i}", v.find(doc, f"e{i}").revision, NOW)
        doc = v.next_save(doc, f"s{i + 1}", NOW)
    return v.set_idle(doc, rng.choice(v.IDLE_CHOICES))


@pytest.mark.parametrize("seed", range(150))
def test_any_document_survives_dump_and_load(seed: int) -> None:
    doc = random_doc(random.Random(seed))
    raw = v.dump(doc)
    assert v.load(raw) == doc
    assert len(raw) % v.PAD_TO == 0
    assert v.dump(v.load(raw)) == raw


def test_a_newer_or_unknown_format_is_refused_and_quotes_nothing() -> None:
    good = json.loads(v.dump(doc_with()))
    bad = [
        {**good, "version": 2},  # needs the part for the way back in
        {**good, "version": 3},
        {**good, "version": True},
        {**good, "format": "other"},
        {**good, "extra": MARK},
        {**good, "saves": []},
        {**good, "changed_at": MARK},
        {**good, "entries": good["entries"] * 2},
        {**good, "entries": [{**good["entries"][0], "kind": MARK}]},
        {**good, "entries": [{**good["entries"][0], "revision": True}]},
        [],
        None,
    ]
    raws = [json.dumps(b).encode() for b in bad]
    raws += [b"", b"\xff\xfe", v.dump(doc_with())[:300], b"[" * 200_000]
    for raw in raws:
        with pytest.raises(v.VaultFileError) as caught:
            v.load(raw)
        assert MARK not in str(caught.value)
        assert caught.value.__context__ is None  # a JSON error would carry the whole document
    with pytest.raises(v.VaultFileError, match="newer version"):
        v.load(raws[1])


def test_a_vault_that_is_too_large_is_refused_before_saving(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setattr(v, "MAX_PAYLOAD", 500)
    with pytest.raises(ValidationError, match="nothing was saved"):
        v.dump(doc_with())


# ---------------------------------------------------------------- nothing secret shown
def test_reprs_and_summaries_hold_no_secret() -> None:
    doc = v.update_entry(doc_with(), "e1", 1, v.Changes(secret="new " + MARK), NOW)
    entry = doc.entries[0]
    detail = v.describe(entry)
    change = v.Changes(title=MARK, secret=MARK, fields=(v.FieldChange("f", MARK, MARK),))
    for thing in (doc, entry, entry.content, entry.history, detail, change, random_words()):
        assert MARK not in repr(thing)
    assert detail.summary.has_secret and detail.summary.has_notes
    assert [f.value for f in detail.fields] == [None, "B"]
    shown = [detail.summary.title, detail.summary.username, detail.summary.url]
    assert not any("s3cret" in s or "note" in s for s in shown)
    word = random_words()
    assert word.value not in repr(word)


def test_reveal_gives_one_value_now_or_from_history() -> None:
    entry = v.update_entry(doc_with(), "e1", 1, v.Changes(secret="new"), NOW).entries[0]
    assert v.reveal(entry, "secret") == "new"
    assert v.reveal(entry, "secret", 2) == "new"
    assert v.reveal(entry, "secret", 1) == LOGIN.secret
    assert v.reveal(entry, "notes") == LOGIN.notes
    assert v.reveal(entry, "field:f1") == "0000 " + MARK
    for what, revision in (("password", None), ("field:zz", None), ("secret", 9)):
        with pytest.raises(NotFoundError):
            v.reveal(entry, what, revision)


# --------------------------------------------------------------------- changes
def test_a_stale_change_is_refused_and_names_the_current_revision() -> None:
    doc = v.update_entry(doc_with(), "e1", 1, v.Changes(secret="from window A"), NOW)
    with pytest.raises(v.VaultConflictError) as caught:
        v.update_entry(doc, "e1", 1, v.Changes(secret="from window B"), NOW)
    assert (caught.value.entry_id, caught.value.revision) == ("e1", 2)
    assert "window A" not in str(caught.value) and "window B" not in str(caught.value)


def test_repeating_a_request_whose_answer_was_lost_changes_nothing() -> None:
    doc = doc_with()
    assert v.add_entry(doc, "e1", v.EntryKind.LOGIN, LOGIN, NOW) is doc
    with pytest.raises(v.VaultConflictError):
        v.add_entry(doc, "e1", v.EntryKind.LOGIN, replace(LOGIN, secret="other"), NOW)
    changed = v.update_entry(doc, "e1", 1, v.Changes(secret="x"), NOW)
    assert v.update_entry(changed, "e1", 1, v.Changes(secret="x"), NOW) is changed
    assert v.update_entry(changed, "e1", 2, v.Changes(secret="x"), NOW) is changed  # no change
    deleted = v.delete_entry(changed, "e1", 2, NOW)
    assert v.delete_entry(deleted, "e1", 2, NOW) is deleted


def test_unknown_hidden_values_are_kept_not_blanked() -> None:
    fields = (v.FieldChange("f1", "Renamed"), v.FieldChange("f3", "New", "v"))
    entry = v.update_entry(doc_with(), "e1", 1, v.Changes(title="T", fields=fields), NOW).entries[0]
    assert entry.content.secret == LOGIN.secret
    assert entry.content.fields == (
        v.CustomField("f1", "Renamed", "0000 " + MARK),
        v.CustomField("f3", "New", "v"),
    )
    assert entry.history[0].content == LOGIN  # the removed field is still in the history
    with pytest.raises(ValidationError, match="needs a value"):
        v.apply_changes(LOGIN, v.Changes(fields=(v.FieldChange("f9", "No value"),)))


def test_delete_keeps_everything_and_only_deleted_entries_can_go_for_good() -> None:
    doc = v.update_entry(doc_with(), "e1", 1, v.Changes(secret="x"), NOW)
    with pytest.raises(ConflictError):
        v.purge_entry(doc, "e1", 2)
    gone = v.delete_entry(doc, "e1", 2, NOW)
    with pytest.raises(ConflictError):
        v.update_entry(gone, "e1", 3, v.Changes(secret="y"), NOW)
    back = v.restore_entry(gone, "e1", NOW).entries[0]
    assert back.content.secret == "x" and back.history == doc.entries[0].history
    with pytest.raises(v.VaultConflictError):  # restored in another window meanwhile
        v.purge_entry(v.restore_entry(gone, "e1", NOW), "e1", 3)
    assert v.purge_entry(gone, "e1", 3).entries == ()


@pytest.mark.parametrize(
    "content",
    [
        replace(LOGIN, title="  "),
        replace(LOGIN, title=MARK * 200),
        replace(LOGIN, secret=MARK * 7000),
        replace(LOGIN, secret=MARK + "\ud800"),
        replace(LOGIN, fields=(v.CustomField("a", MARK, "1"), v.CustomField("a", MARK, "2"))),
        replace(LOGIN, fields=(v.CustomField("", MARK, "1"),)),
        replace(LOGIN, fields=(v.CustomField("a", " ", MARK),)),
        replace(LOGIN, fields=tuple(v.CustomField(str(i), MARK, "") for i in range(101))),
    ],
)
def test_bad_content_is_refused_without_repeating_it(content: v.Content) -> None:
    with pytest.raises(ValidationError) as caught:
        v.check_content(content)
    assert MARK not in str(caught.value)


def test_a_document_knows_whether_it_continues_another() -> None:
    a = doc_with()
    b = v.next_save(a, "s2", NOW)
    other = v.next_save(a, "s2-other", NOW)
    assert b.follows(a) and b.follows(b) and not a.follows(b) and not other.follows(b)
    assert not replace(b, vault_id="else").follows(a)
    for i in range(v.MAX_SAVES + 50):
        b = v.next_save(b, f"x{i}", NOW)
    assert len(b.saves) == v.MAX_SAVES and not b.follows(a)  # too long ago: treated as unknown


# ------------------------------------------------------------------ passphrase
def test_passphrase_rules() -> None:
    good = "brave otters paint 9 lanterns"
    assert v.check_passphrase(good) == good.encode()
    assert v.normalise_passphrase("a\u0308") == v.normalise_passphrase("ä") == "ä".encode()
    bad = [
        "short",
        "abababababababababab",
        " " + good,
        good + "\n",
        good[:9] + "\n" + good,
        "x y" * 999,
        good + "\ud800",
    ]
    for text in bad:
        with pytest.raises(ValidationError) as caught:
            v.check_passphrase(text)
        assert text not in str(caught.value)
        assert caught.value.__context__ is None


# ------------------------------------------------------------------- generator
def test_random_password_has_every_group_and_only_allowed_characters() -> None:
    for _ in range(300):
        got = random_password(8, avoid_look_alikes=True).value
        assert len(got) == 8 and not set(got) & LOOK_ALIKES
        assert all(any(c in chars for c in got) for chars in GROUPS.values())
    assert random_password(64, ("digits",)).value.isdigit()
    assert random_password(20).bits > 125
    assert len({random_password(20).value for _ in range(200)}) == 200


def test_the_number_of_possible_passwords_is_exact() -> None:
    # groups "ab" and "1", length 3: 3**3, minus 2**3 without "1", minus 1 without a letter
    assert _count(3, [2, 1]) == 27 - 8 - 1


def test_words() -> None:
    assert len(WORDS) == len(set(WORDS)) == 7772
    assert all(w.isascii() and w.isalpha() and w.islower() and len(w) >= 3 for w in WORDS)
    got = random_words()
    assert len(got.value.split("-")) == 6 and set(got.value.split("-")) <= set(WORDS)
    assert 77 < got.bits < 78
    v.check_passphrase(random_words(4).value)


@pytest.mark.parametrize(
    "make",
    [
        lambda: random_password(7),
        lambda: random_password(129),
        lambda: random_password(20, ()),
        lambda: random_password(20, ("lower", "lower")),
        lambda: random_password(20, ("greek",)),
        lambda: random_words(3),
        lambda: random_words(6, "x"),
    ],
)
def test_generator_limits(make) -> None:  # type: ignore[no-untyped-def]
    with pytest.raises(ValidationError):
        make()
