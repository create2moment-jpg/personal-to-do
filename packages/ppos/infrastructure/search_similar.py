"""Words spelled a little differently from what was typed, for when the exact search finds little.

Candidates come from the words of the index (stems) and of the titles. They are only used to
search again, never shown, and that search leaves locked notes and boards out. Quoted words and
words to leave out are never changed.
"""

from __future__ import annotations

import re
import sqlite3
from contextlib import closing

from ppos.domain.search_query import SearchQuery
from ppos.infrastructure.fts_query import left_out_of, phrase
from ppos.infrastructure.search_sql import UNLOCKED

_WORD = re.compile(r"\w+", re.UNICODE)
MIN_LENGTH = 4  # shorter words have too many neighbours
_PER_WORD = 4


def distance(a: str, b: str, most: int) -> int:
    """Edits between two words (a swap of two letters is one); ``most + 1`` when more than that."""
    if abs(len(a) - len(b)) > most:
        return most + 1
    before: list[int] = []
    row = list(range(len(b) + 1))
    for i, ca in enumerate(a, 1):
        new = [i] + [0] * len(b)
        for j, cb in enumerate(b, 1):
            new[j] = min(row[j] + 1, new[j - 1] + 1, row[j - 1] + (ca != cb))
            if i > 1 and j > 1 and ca == b[j - 2] and a[i - 2] == cb:
                new[j] = min(new[j], before[j - 2] + 1)
        if min(new) > most:
            return most + 1
        before, row = row, new
    return row[-1]


def _stem(word: str) -> str:
    with closing(sqlite3.connect(":memory:")) as db:
        db.execute("CREATE VIRTUAL TABLE t USING fts5(x, tokenize = 'porter unicode61')")
        db.execute("CREATE VIRTUAL TABLE v USING fts5vocab(t, 'row')")
        db.execute("INSERT INTO t VALUES (?)", (word,))
        row = db.execute("SELECT term FROM v").fetchone()
    return str(row[0]) if row else word


def _vocabulary(conn: sqlite3.Connection) -> None:
    """The index's own list of words, as a table of this connection (nothing is stored)."""
    conn.execute("PRAGMA query_only = OFF")
    try:
        conn.execute(
            "CREATE VIRTUAL TABLE IF NOT EXISTS temp.search_words"
            " USING fts5vocab('main', 'search_index', 'row')"
        )
    finally:
        conn.execute("PRAGMA query_only = ON")


# the words of the titles, kept until something is indexed anew (a new or changed item gets a new
# last row, locking one too); words of something deleted only find nothing
_TITLES: dict[str, tuple[int, set[str]]] = {}


def _title_words(conn: sqlite3.Connection) -> set[str]:
    path = str(conn.execute("PRAGMA database_list").fetchone()[2])
    last = int(conn.execute("SELECT COALESCE(max(rowid), 0) FROM search_index").fetchone()[0])
    kept = _TITLES.get(path)
    if kept and kept[0] == last:
        return kept[1]
    words: set[str] = set()
    for r in conn.execute(f"SELECT title FROM search_index WHERE {UNLOCKED}"):
        words.update(_WORD.findall(r[0].lower()))
    _TITLES[path] = (last, words)
    return words


def similar_match(conn: sqlite3.Connection, query: SearchQuery) -> str | None:
    """The query with each unknown word replaced by its neighbours, or None when there are none."""
    unknown = [
        t
        for t in query.wanted
        if not t.quoted
        and len(t.words[0]) >= MIN_LENGTH
        and not t.words[0].isdigit()
        and conn.execute(
            f"SELECT 1 FROM search_index WHERE search_index MATCH ? AND {UNLOCKED} LIMIT 1",
            (phrase(t),),
        ).fetchone()
        is None
    ]
    if not unknown:
        return None
    _vocabulary(conn)
    titles = _title_words(conn)
    parts = []
    for term in query.wanted:
        if term not in unknown:
            parts.append(phrase(term))
            continue
        word = term.words[0].lower()
        near = _near(conn, word, titles)
        if not near:
            return None
        parts.append(f"({' OR '.join(f'{chr(34)}{w}{chr(34)}*' for w in near)})")
    match = " AND ".join(parts)
    return f"({match}) NOT ({left_out_of(query)})" if query.left_out else match


def _near(conn: sqlite3.Connection, word: str, titles: set[str]) -> list[str]:
    most = 1 if len(word) < 8 else 2
    stem = _stem(word)
    firsts = sorted(set(word[:2]))  # a typing error in the very first letter is rare
    found: dict[str, tuple[int, int]] = {}
    letters, stem_letters = set(word), set(stem)

    def far(mine: set[str], other: str) -> bool:
        """Cheap first look: every letter one word lacks takes an edit of its own."""
        return len(mine.difference(other)) > most

    for first in firsts:
        for term, docs in conn.execute(
            "SELECT term, doc FROM temp.search_words"
            " WHERE term >= ? AND term < ? AND length(term) BETWEEN ? AND ?",
            (first, first + "\U0010ffff", max(3, len(stem) - most), len(word) + most),
        ):
            if far(stem_letters, term):
                continue
            d = distance(stem, term, most)
            if d <= most:
                found[term] = (d, -docs)
    for title in titles:
        if title[0] not in firsts or len(title) < len(word) - most or far(letters, title):
            continue
        d = min(distance(word, title, most), distance(word, title[: len(word)], most))
        if d <= most and (title not in found or d < found[title][0]):
            found[title] = (d, 0)
    return sorted(found, key=lambda w: (found[w], w))[:_PER_WORD]
