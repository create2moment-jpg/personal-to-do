"""Weekly tidy: where a note in the Inbox could live, and which tags fit it, by plain rules.

The rules use only what the workspace already says: projects and areas named in the note, the
homes of the notes it links to (and that link to it), of notes with the same tags, and of notes
with a similar title. Each suggestion carries its reasons, and nothing changes until the owner
approves it. A locked note is described by its title alone: the caller gives no text for it.
"""

from __future__ import annotations

import re
from collections import Counter, defaultdict
from collections.abc import Iterable
from dataclasses import dataclass

from ppos.domain.note_homes import NoteHome, Placement

ENOUGH = 1.5  # below this nothing is suggested: a wrong guess costs more than no guess
MAX_TAGS = 3
_WORDS = re.compile(r"[\w][\w'-]*", re.UNICODE)
_COMMON = frozenset(
    """the and for with from this that note notes new old about into your our you are was were
    will can not how what why when who all any one two day week meeting draft todo list""".split()  # noqa: SIM905
)


@dataclass(frozen=True)
class TidyNote:
    id: str
    title: str
    text: str  # "" for a locked note
    tags: tuple[str, ...]
    where: Placement
    links: frozenset[str] = frozenset()  # ids it links to and ids that link to it


@dataclass(frozen=True)
class Place:
    """A project or area a note can go to, and how it is named."""

    where: Placement
    name: str  # "Hybrid retrieval", "Feedback"
    label: str  # "Projects › Hybrid retrieval", "Folders › Career › Feedback"


@dataclass(frozen=True)
class Suggestion:
    where: Placement | None
    label: str
    why: tuple[str, ...]
    tags: tuple[str, ...]


def title_words(title: str) -> frozenset[str]:
    return frozenset(
        w for w in (m.lower() for m in _WORDS.findall(title)) if len(w) > 2 and w not in _COMMON
    )


def _named(name: str, text: str) -> bool:
    return (
        len(name) >= 3
        and re.search(rf"(?<!\w){re.escape(name.casefold())}(?!\w)", text) is not None
    )


class Tidier:
    """Built once for all notes of the Inbox; ``suggest`` is then cheap."""

    def __init__(self, notes: Iterable[TidyNote], places: Iterable[Place]) -> None:
        self.places = {p.where: p for p in places}
        self.notes = {n.id: n for n in notes}
        # only notes that already live somewhere teach anything
        filed = [
            n
            for n in self.notes.values()
            if n.where in self.places or n.where.home == NoteHome.LIBRARY
        ]
        self._by_tag: dict[str, Counter[Placement]] = defaultdict(Counter)
        self._by_word: dict[str, list[TidyNote]] = defaultdict(list)
        for n in filed:
            for t in n.tags:
                self._by_tag[t][n.where] += 1
            for w in title_words(n.title):
                self._by_word[w].append(n)
        self.tags = Counter(t for n in self.notes.values() for t in n.tags)

    def label(self, where: Placement) -> str:
        return self.places[where].label if where in self.places else "Library"

    def suggest(self, note: TidyNote) -> Suggestion:
        score: Counter[Placement] = Counter()
        why: dict[Placement, list[str]] = defaultdict(list)

        def add(where: Placement, points: float, reason: str) -> None:
            score[where] += points  # type: ignore[assignment]
            if reason not in why[where]:
                why[where].append(reason)

        title, text = note.title.casefold(), note.text.casefold()
        for where, place in self.places.items():
            name = place.name.casefold()
            kind = "project" if where.home == NoteHome.PROJECT else "area"
            if _named(name, title):
                add(where, 4, f"the title names the {kind} “{place.name}”")
            elif _named(name, text):
                add(where, 2.5, f"the text names the {kind} “{place.name}”")
        for other in sorted(note.links):
            n = self.notes.get(other)
            if n and (n.where in self.places or n.where.home == NoteHome.LIBRARY):
                add(n.where, 2, f"linked with “{n.title}”")
        for tag in note.tags:
            homes = self._by_tag.get(tag)
            if not homes:
                continue
            total = sum(homes.values())
            for where, count in homes.items():
                add(where, 2 * count / total, f"other #{tag} notes are there")
        words = title_words(note.title)
        alike: Counter[str] = Counter()
        for w in words:
            for n in self._by_word.get(w, []):
                alike[n.id] += 1
        for other, shared in alike.most_common(5):
            if shared < 2:
                break
            n = self.notes[other]
            add(n.where, 1 + 0.25 * shared, f"like “{n.title}”")

        best = max(score, key=lambda p: (score[p], self.label(p)), default=None)
        if best is not None and score[best] < ENOUGH:
            best = None
        return Suggestion(
            best,
            self.label(best) if best is not None else "",
            tuple(why[best][:3]) if best is not None else (),
            self._tags_for(note, f"{title}\n{text}"),
        )

    def _tags_for(self, note: TidyNote, text: str) -> tuple[str, ...]:
        """Tags already in use that the note's words name, or that the notes it links with share."""
        found: Counter[str] = Counter()
        for tag, used in self.tags.items():
            if _named(tag.split("/")[-1].replace("-", " "), text) or _named(tag, text):
                found[tag] += 2 + min(used, 20) / 100  # type: ignore[assignment]
        shared = Counter(t for o in note.links if o in self.notes for t in self.notes[o].tags)
        for tag, count in shared.items():
            if count >= 2:
                found[tag] += count
        return tuple(t for t, _ in found.most_common() if t not in note.tags)[:MAX_TAGS]


_PLACE = re.compile(r"^\s*PLACE\s*:\s*#?(\d+)", re.IGNORECASE | re.MULTILINE)
_TAGS = re.compile(r"^\s*TAGS\s*:(.*)$", re.IGNORECASE | re.MULTILINE)


def read_answer(answer: str, places: list[Place]) -> tuple[Place | None, list[str]]:
    """The model's two lines. Only a place from the list counts; anything else means none."""
    found = _PLACE.search(answer)
    number = int(found.group(1)) if found else 0
    place = places[number - 1] if 0 < number <= len(places) else None
    line = _TAGS.search(answer)
    tags: list[str] = []
    for raw in (line.group(1) if line else "").split(","):
        tag = raw.strip().lstrip("#").lower().replace(" ", "-")
        if (
            re.fullmatch(r"[\w][\w/-]{0,40}", tag)
            and tag not in tags
            and tag not in ("none", "nothing")
        ):
            tags.append(tag)
    return place, tags[:MAX_TAGS]
