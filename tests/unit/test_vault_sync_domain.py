"""The rules of the vault's sync: a strong passphrase, and one vault from two. All made up."""

from __future__ import annotations

from dataclasses import replace
from datetime import datetime, timedelta, timezone

import pytest

from ppos.domain import secrets_vault as v
from ppos.domain.secret_generator import random_password, random_words
from ppos.domain.vault_sync import OwnPassphraseError, VaultSyncError, check_for_sync, grade, merge
from ppos.shared.errors import ValidationError

T0 = datetime(2026, 12, 1, 8, tzinfo=timezone.utc)


def at(minutes: int) -> datetime:
    return T0 + timedelta(minutes=minutes)


def start() -> v.VaultDoc:
    doc = v.new_doc("vault-1", "s1", T0)
    doc = v.add_entry(
        doc, "a", v.EntryKind.LOGIN, v.Content(title="Shop", username="sam", secret="one"), T0
    )
    return v.next_save(doc, "s2", T0)


def edit(doc: v.VaultDoc, save: str, minute: int, entry: str = "a", **values: str) -> v.VaultDoc:
    revision = v.find(doc, entry).revision
    doc = v.update_entry(doc, entry, revision, v.Changes(**values), at(minute))  # type: ignore[arg-type]
    return v.next_save(doc, save, at(minute))


def both_ways(o: v.VaultDoc, t: v.VaultDoc, b: v.VaultDoc | None) -> v.VaultDoc:
    """The same two copies give the same entries on both computers, and the result follows both."""
    one, two = merge(o, t, b, "m1", at(99)), merge(t, o, b, "m2", at(98))
    assert {e.id: e for e in one.doc.entries} == {e.id: e for e in two.doc.entries}
    assert sorted(one.both_changed) == sorted(two.both_changed)
    assert one.doc.follows(o) and one.doc.follows(t)
    assert one.doc.revision > max(o.revision, t.revision)
    assert v.load(v.dump(one.doc)) == one.doc  # the format did not change
    return one.doc


def test_what_the_app_generates_is_strong_enough() -> None:
    for separator in "- ._":
        assert grade(random_words(6, separator).value.encode()) == "strong"
    for groups, length in (
        (("lower", "upper", "digits", "symbols"), 20), (("lower", "digits"), 20),
        (("lower", "digits"), 24), (("lower", "upper", "digits"), 18), (("lower",), 24),
    ):  # fmt: skip
        good = [grade(random_password(length, groups).value.encode()) for _ in range(300)]
        assert good.count("strong") >= 294, groups  # about 1 in 700 looks like language


@pytest.mark.parametrize(
    "own",
    [
        "we fed eleven purple herons behind Oma's shed",
        "To be, or not to be, that is the question:",  # nobody can tell that this is famous
        "mein-hund-bellt-den-mond-an-wenn-es-regnet",
        "mydogrexbarksatthemoonwhenitrains",
    ],
)
def test_what_a_person_made_up_needs_a_separate_yes(own: str) -> None:
    assert grade(own.encode()) == "own"
    with pytest.raises(OwnPassphraseError, match=r"every version for ever.*famous lines"):
        check_for_sync(own.encode())
    check_for_sync(own.encode(), own_ok=True)


@pytest.mark.parametrize(
    "weak",
    [
        pytest.param(random_words(5).value, id="five-random-words"),  # from the list, but too few
        "maple-maple-maple-maple-maple-orbit",
        "my dog likes cheese",  # enough for section 4
        "Password2024Password2024!!",
        "MyDogRexBarks2019!!",
        "WirFahrenNachBerlin2024!",
        "DerWegIstDasZiel!2023",
        "24.12.1998-31.12.2001",
        "abcdefghijklmnopqrstuvwxyz0123456789",
    ],
)
def test_a_passphrase_that_is_fine_here_may_be_too_weak_to_send(weak: str) -> None:
    assert grade(weak.encode()) == "weak"
    with pytest.raises(ValidationError, match="not strong enough"):
        check_for_sync(weak.encode(), own_ok=True)


def test_changes_to_different_entries_and_fields_are_both_kept() -> None:
    base = start()
    ours = v.next_save(
        v.add_entry(base, "b", v.EntryKind.NOTE, v.Content(title="New here"), at(1)), "o", at(1)
    )
    ours = edit(ours, "o2", 2, username="kim")
    theirs = edit(base, "t", 3, secret="two")
    doc = both_ways(ours, theirs, base)
    entry = v.find(doc, "a")
    assert (entry.content.username, entry.content.secret) == ("kim", "two")
    assert entry.content.fields == () and v.find(doc, "b").content.title == "New here"
    assert merge(ours, theirs, base, "m", at(9)).both_changed == ()


@pytest.mark.parametrize("known", [True, False], ids=["base", "no base"])
def test_a_value_changed_on_both_sides_is_kept_twice(known: bool) -> None:
    base = start()
    ours, theirs = edit(base, "o", 5, secret="from-here"), edit(base, "t", 7, secret="from-there")
    doc = both_ways(ours, theirs, base if known else None)
    entry = v.find(doc, "a")
    assert entry.content.secret == "from-there"  # the newer one
    [kept] = entry.content.fields
    assert kept.value == "from-here" and kept.hidden and "other computer" in kept.name
    assert "from-here" not in repr(entry)
    old = {h.revision: h.content.secret for h in entry.history}
    assert len(old) == len(entry.history) and {"one", "from-here"} <= set(old.values())
    assert entry.revision > max(old)
    # Merging what was merged already adds nothing
    again = merge(doc, replace(doc, saves=(*doc.saves, "x")), None, "m", at(100)).doc
    assert again.entries == doc.entries


def test_custom_fields_are_merged_one_by_one() -> None:
    f = v.CustomField
    base = start()
    entry = v.find(base, "a")

    def having(save: str, minute: int, *fields: v.CustomField) -> v.VaultDoc:
        new = replace(
            entry, revision=2, updated_at=at(minute), content=replace(entry.content, fields=fields)
        )
        return v.next_save(replace(base, entries=(new,)), save, at(minute))

    old = having("s3", 1, f("pin", "PIN", "1"), f("gone", "Old", "x"), f("same", "Same", "y"))
    ours = having("o", 5, f("pin", "PIN", "2"), f("same", "Same", "y"), f("mine", "Mine", "m"))
    theirs = having("t", 6, f("pin", "PIN", "3"), f("gone", "Old", "x"), f("same", "Same", "z"))
    ours, theirs = (replace(d, saves=(*old.saves, d.saves[-1])) for d in (ours, theirs))
    fields = {x.name: x.value for x in v.find(both_ways(ours, theirs, old), "a").content.fields}
    assert fields == {"PIN": "3", "PIN (other computer)": "2", "Same": "z", "Mine": "m"}


def test_an_edit_wins_over_a_delete_and_a_delete_over_nothing() -> None:
    base = start()
    gone = v.next_save(v.delete_entry(base, "a", 1, at(5)), "o", at(5))
    edited = edit(base, "t", 3, secret="two")
    entry = v.find(both_ways(gone, edited, base), "a")
    assert entry.deleted_at is None and entry.content.secret == "two"
    other = v.next_save(
        v.add_entry(base, "b", v.EntryKind.NOTE, v.Content(title="B"), at(6)), "t", at(6)
    )
    assert v.find(both_ways(gone, other, base), "a").deleted_at == at(5)


def test_deleted_for_good_stays_deleted_unless_it_was_changed() -> None:
    base = start()
    gone = v.purge_entry(v.delete_entry(base, "a", 1, at(1)), "a", 2)
    gone = v.next_save(gone, "o", at(1))
    other = v.next_save(
        v.add_entry(base, "b", v.EntryKind.NOTE, v.Content(title="B"), at(6)), "t", at(6)
    )
    assert [e.id for e in both_ways(gone, other, base).entries] == ["b"]
    assert [e.id for e in both_ways(gone, edit(base, "t", 2, secret="x"), base).entries] == ["a"]
    assert {e.id for e in both_ways(gone, other, None).entries} == {"a", "b"}  # not known: kept


def test_many_saves_on_both_sides_still_follow() -> None:
    base = ours = theirs = start()
    for i in range(v.MAX_SAVES + 20):
        ours, theirs = v.next_save(ours, f"o{i}", at(i)), v.next_save(theirs, f"t{i}", at(i))
    doc = both_ways(ours, theirs, base)
    assert len(doc.saves) <= v.MAX_SAVES and len(set(doc.saves)) == len(doc.saves)


def test_another_vault_is_never_mixed_in() -> None:
    with pytest.raises(VaultSyncError) as err:
        merge(start(), replace(start(), vault_id="vault-2"), None, "m", T0)
    assert err.value.reason == "other_vault"
