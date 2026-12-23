"""Commands to fill in and copy: code blocks of unlocked notes, and Prompt Book pages."""

from __future__ import annotations

from dataclasses import dataclass

from ppos.application.ports import UnitOfWorkFactory
from ppos.domain.blanks import code_blocks, parse_blanks

MAX_SNIPPETS = 500
MAX_TEXT = 20_000


@dataclass(frozen=True)
class Snippet:
    source: str  # "note" or "page"
    id: str
    index: int
    title: str
    text: str
    starred: bool


class SnippetService:
    def __init__(self, uow: UnitOfWorkFactory) -> None:
        self._uow = uow

    def all(self) -> list[Snippet]:
        """Code blocks with blanks or in a starred note; prompts with blanks or a rating."""
        out: list[Snippet] = []
        with self._uow.read() as uow:
            for note_id, title, body, starred in uow.notes.command_notes():
                for index, text in enumerate(code_blocks(body)):
                    if len(text) <= MAX_TEXT and (starred or parse_blanks(text)):
                        out.append(Snippet("note", note_id, index, title, text, starred))
            for page_id, title, body, starred in uow.books.command_pages():
                if len(body) <= MAX_TEXT and (starred or parse_blanks(body)):
                    out.append(Snippet("page", page_id, 0, title, body, starred))
        out.sort(key=lambda s: not s.starred)  # stable: the newest stay first within each half
        return out[:MAX_SNIPPETS]
