"""Calendar import links attendees already in People, by name or email, when unambiguous (B7-8)."""

from datetime import date

from ppos.bootstrap import Container


def _event(uid: str, day: str, lines: str) -> str:
    return (
        "BEGIN:VCALENDAR\nVERSION:2.0\nPRODID:-//t//EN\nBEGIN:VEVENT\n"
        f"UID:{uid}@t\nSUMMARY:{uid}\nDTSTART:{day}T100000Z\nDTEND:{day}T110000Z\n{lines}"
        "END:VEVENT\nEND:VCALENDAR\n"
    )


def _people(c: Container, title: str) -> list[str]:
    ms, _ = c.meetings.between(date(2026, 11, 24), date(2026, 12, 31))
    m = next(m for m in ms if m.title == title)
    names = {p.id: p.name for p in c.meetings.people()}
    return sorted(names[i] for i in m.people_ids)


def test_attendees_by_name_and_email_are_linked_and_strangers_are_not_created(
    container: Container,
) -> None:
    c = container
    c.people.add("Priya Sharma")
    c.people.add("Dana")
    c.meetings.import_ics(
        "a.ics",
        _event(
            "one-on-one",
            "20261203",
            "ORGANIZER;CN=Dana:mailto:dana@corp.example\n"
            "ATTENDEE;CN=Priya Sharma:mailto:psharma@corp.example\n"
            "ATTENDEE;CN=Stranger Person:mailto:stranger@corp.example\n",
        ),
    )
    assert _people(c, "one-on-one") == ["Dana", "Priya Sharma"]
    assert {p.name for p in c.meetings.people()} == {"Priya Sharma", "Dana"}  # nobody was created


def test_email_first_dot_last_and_last_comma_first_match(container: Container) -> None:
    c = container
    c.people.add("Priya Sharma")
    c.meetings.import_ics(
        "b.ics", _event("by-email", "20261203", "ATTENDEE:mailto:priya.sharma@corp.example\n")
    )
    c.meetings.import_ics(
        "c.ics", _event("by-comma", "20261204", 'ATTENDEE;CN="Sharma, Priya":mailto:x@y.example\n')
    )
    assert _people(c, "by-email") == ["Priya Sharma"]
    assert _people(c, "by-comma") == ["Priya Sharma"]


def test_an_ambiguous_name_links_nobody(container: Container) -> None:
    c = container
    c.people.add("Priya Sharma")
    c.people.add("Priya Nair")
    c.meetings.import_ics(
        "d.ics", _event("two-priyas", "20261203", "ATTENDEE;CN=Priya:mailto:p@x.example\n")
    )
    assert _people(c, "two-priyas") == []


def test_a_lone_first_name_links_when_only_one_person_has_it(container: Container) -> None:
    c = container
    c.people.add("Priya Sharma")
    c.meetings.import_ics(
        "e.ics", _event("first-only", "20261203", "ATTENDEE;CN=Priya:mailto:p@x.example\n")
    )
    assert _people(c, "first-only") == ["Priya Sharma"]


def test_a_reimport_links_a_meeting_with_no_people_but_keeps_a_link_you_chose(
    container: Container,
) -> None:
    c = container
    ics = _event("again", "20261203", "ATTENDEE;CN=Priya Sharma:mailto:p@x.example\n")
    c.meetings.import_ics("f.ics", ics)  # Priya is not in People yet: nobody linked
    assert _people(c, "again") == []
    c.people.add("Priya Sharma")
    c.meetings.import_ics("f.ics", ics)
    assert _people(c, "again") == ["Priya Sharma"]
    c.meetings.import_ics("f.ics", ics)  # a second import changes nothing
    assert _people(c, "again") == ["Priya Sharma"]
