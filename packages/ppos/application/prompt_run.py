"""A saved prompt of the Prompt Book run on the text of an open note, by the model on this computer.

Nothing is changed here: the answer is a proposal that the person inserts or discards. Only the
prompt and the note's text are sent. A locked note is refused, and what is locked elsewhere is
taken out of both texts (``ask_veil``) and put back into the answer."""

from __future__ import annotations

import re
from collections.abc import Callable, Generator, Iterator
from typing import Any

from ppos.application.ask_veil import Veil, restore, veil_now
from ppos.application.ports import UnitOfWorkFactory
from ppos.domain import hidden
from ppos.domain.blanks import fill_blanks
from ppos.domain.book import NodeKind
from ppos.domain.dialogues import NOT_FOR_MODEL
from ppos.domain.wikilinks import parse_links, title_key
from ppos.shared.errors import NotFoundError, ValidationError

TEMPLATE = "02_writing/run_on_note/v1.md"
MAX_TEXT = 12_000  # of the note; a longer one is sent up to here, and the answer says so
MAX_PROMPT = 8_000

_NOTE_ADDRESS = re.compile(r"#/notes/([A-Za-z0-9-]{1,64})")

# a line that would read as the end of the fence around the data
_FENCE = re.compile(r"(?m)^([ \t]*)(<{3,}|>{3,})(?=[ \t]*$)")

# (template, values) -> (pieces as the model writes, model, template ref)
Stream = Callable[[str, dict[str, str]], tuple[Iterator[str], str, str]]


def fenced(text: str) -> str:
    """Data cannot close its own fence: such a line is written with spaces between the signs."""
    return _FENCE.sub(lambda m: m[1] + " ".join(m[2]), text)


def first_part(text: str, most: int) -> str:
    """The start of ``text``, cut between lines, or between words when one line is that long."""
    if len(text) <= most:
        return text
    at = text.rfind("\n", 0, most + 1)
    if at < most // 2:
        at = text.rfind(" ", 0, most + 1)
    head = text[: at if at >= most // 2 else most]
    # never the first half of a stand-in: it goes whole
    opened = head.rfind("⟦")
    return (head[:opened] if opened > head.rfind("⟧") else head).rstrip()


class PromptRunService:
    def __init__(
        self,
        uow: UnitOfWorkFactory,
        stream: Stream,
        why_not: Callable[[], str],
        unlocked: Callable[[], bool],
    ) -> None:
        self._uow = uow
        self._unlocked = unlocked
        self._stream = stream
        self.why_not = why_not  # "" when the model may be used

    def pages(self) -> list[tuple[str, str, str, bool]]:
        with self._uow.read() as uow:
            return uow.books.prompt_pages()

    def _open(self, note_id: str) -> None:
        with self._uow.read() as uow:
            note = uow.notes.get(note_id)
            page = note_id in uow.dialogues.pages()
        if note is None:
            raise NotFoundError("note", note_id)
        if note.locked:
            raise ValidationError("this note is locked: its text is never given to the model")
        if page:
            raise ValidationError(NOT_FOR_MODEL)

    def _prompt(self, prompt_id: str) -> str:
        with self._uow.read() as uow:
            page = uow.books.get_node(prompt_id)
        if page is None or page.kind != NodeKind.PAGE:
            raise NotFoundError("prompt", prompt_id)
        return page.body

    def _used(self, texts: str, locked: set[str]) -> list[str]:
        """The open notes that ``texts`` links to, embeds or gives the address of."""
        named = {title_key(link.target) for link in parse_links(texts)}
        ids = set(_NOTE_ADDRESS.findall(texts))
        if named:
            with self._uow.read() as uow:
                ids |= {i for i, title, _, _ in uow.notes.titles() if title_key(title) in named}
        return sorted(ids - locked)

    def run(
        self, note_id: str, prompt_id: str, values: dict[str, str], text: str
    ) -> Generator[dict[str, Any]]:
        """Check now, then ``start`` (how much of the text goes), ``delta`` while the model
        writes, and one ``done`` with the whole answer (or ``error``)."""
        if why := self.why_not():
            from ppos.ai.provider import AIUnavailableError

            raise AIUnavailableError(why)
        self._open(note_id)
        prompt = fill_blanks(self._prompt(prompt_id), values).strip()
        if not prompt:
            raise ValidationError("that prompt is empty")
        if len(prompt) > MAX_PROMPT:
            raise ValidationError(
                f"that prompt is too long to run on a note (up to {MAX_PROMPT:,} characters)"
            )
        text = text.strip("\n")
        if not text.strip():
            raise ValidationError("the note is empty: there is nothing to run the prompt on")
        was_open = self._unlocked()
        veil = veil_now(self._uow)
        held: dict[str, str] = {}
        # the whole text is blanked first and cut afterwards: a cut title would not be known
        masked = veil.mask(text, held, whole=True)
        sent = first_part(masked, MAX_TEXT)
        chunks, model, ref = self._stream(
            TEMPLATE,
            {"instruction": fenced(veil.mask(prompt, held, whole=True)), "text": fenced(sent)},
        )
        cut = len(sent) < len(masked)
        return self._events(
            note_id,
            veil,
            held,
            chunks,
            model,
            ref,
            {
                "sent": len(restore(sent, held)),
                "total": len(text),
                "cut": cut,
                # the page throws the proposal away when one of these is locked later
                "used": self._used(f"{prompt}\n{text}", veil.ids),
            },
            was_open,
        )

    def _events(
        self,
        note_id: str,
        veil: Veil,
        held: dict[str, str],
        chunks: Iterator[str],
        model: str,
        ref: str,
        part: dict[str, Any],
        was_open: bool,
    ) -> Generator[dict[str, Any]]:
        parts: list[str] = []
        closed = {
            "type": "error",
            "message": "The lock closed: run the prompt again.",
            "drop": True,
        }
        try:
            yield {"type": "start", "model": model, **part}
            for piece in chunks:
                if was_open and not self._unlocked():
                    yield closed
                    return
                parts.append(piece)
                yield {"type": "delta", "text": piece}
            answer = restore(veil.read("".join(parts).strip()), held)
            # locked while the model worked: the answer is thrown away, what was shown of it too
            if was_open and not self._unlocked():
                yield closed
                return
            try:
                self._open(note_id)
                if veil_now(self._uow).has_more_than(veil):
                    raise ValidationError("something was locked meanwhile: run the prompt again")
            except ValidationError as exc:
                yield {"type": "error", "message": str(exc), "drop": True}
                return
            lines = answer.split("\n")
            kept = [line for line in lines if not hidden.holds(line)]
            answer = "\n".join(kept).strip()
            if not answer:
                raise ValidationError("the model returned nothing that can be used: try again")
            with self._uow() as uow:
                uow.audit.record(
                    "note", note_id, "ai_propose", actor="ai",
                    details={"model": model, "template": ref},
                )  # fmt: skip
                uow.commit()
            gone = len(lines) - len(kept)
            yield {
                "type": "done",
                "text": answer,
                "note": hidden.left_out(gone) if gone else "",
            }
        except Exception as exc:  # said to the person; nothing was changed
            yield {"type": "error", "message": str(exc) or type(exc).__name__}
        finally:  # stopped or left: release the model server right away
            close = getattr(chunks, "close", None)
            if close is not None:
                close()
