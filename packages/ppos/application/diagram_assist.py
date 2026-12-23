"""Words to a drawing with the local model (smart drawing, step 3).

The model only writes text for the Draw panel. It is sent the wish and the text of this one drawing,
never anything read from the board, and never anything for a locked board. Nothing is stored: the
person sees the text, may change it and places it, or not.
"""

from __future__ import annotations

from collections.abc import Callable

from ppos.application.ask_veil import restore, veil_now
from ppos.application.brainstorm import RunTemplate
from ppos.application.ports import UnitOfWorkFactory
from ppos.domain import hidden
from ppos.domain.diagram_draft import draft_text, proposals
from ppos.shared.errors import NotFoundError, ValidationError

DRAW_TEMPLATE = "15_boards/draw/v1.md"
SUGGEST_TEMPLATE = "15_boards/draw_suggest/v1.md"


class DiagramAssistService:
    def __init__(
        self, uow: UnitOfWorkFactory, run_template: RunTemplate, enabled: Callable[[], bool]
    ) -> None:
        self._uow = uow
        self._run = run_template
        self._enabled = enabled

    def draft(self, board_id: str, wish: str, current: str, error: str) -> tuple[str, str, int]:
        """(diagram text, model, lines left out because they name something locked).
        ``error``: what the reader found wrong with the last answer."""
        if not wish.strip():
            raise ValidationError("say what to draw")
        answer, model = self._ask(
            board_id, DRAW_TEMPLATE, {"wish": wish.strip(), "current": current}, error
        )
        text = draft_text(answer)
        if text is None:
            raise _unusable()
        text, gone = _without_hidden(text)
        if not text.strip():
            raise _nothing_left(gone)
        return text, model, gone

    def suggest(
        self, board_id: str, current: str, error: str
    ) -> tuple[list[tuple[str, str]], str, int]:
        """([(what is better, diagram text)], model, lines left out)."""
        if not current.strip():
            raise ValidationError("there is no drawing to improve yet")
        answer, model = self._ask(board_id, SUGGEST_TEMPLATE, {"current": current}, error)
        out: list[tuple[str, str]] = []
        gone = 0
        for title, text in proposals(answer):
            text, n = _without_hidden(text)
            gone += n
            if text.strip():
                out.append((hidden.shown(title), text))
        return out, model, gone

    def _open(self, board_id: str) -> None:
        with self._uow.read() as uow:
            board = uow.boards.get(board_id)
            if board is None:
                raise NotFoundError("board", board_id)
            if board.locked:
                raise ValidationError("this board is locked: its text is never given to the model")

    def _ask(
        self, board_id: str, template: str, values: dict[str, str], error: str
    ) -> tuple[str, str]:
        if not self._enabled():
            from ppos.ai.provider import AIUnavailableError

            raise AIUnavailableError("Local AI is off — turn it on in Settings → Local AI.")
        self._open(board_id)
        retry = (
            f"\nYour last answer could not be read: {' '.join(error.split())}\n"
            "Answer again in the text form only."
            if error.strip()
            else ""
        )
        # locked names get placeholders, and come back in the drawing
        veil = veil_now(self._uow)
        veil.note(values.get("wish", ""))
        held: dict[str, str] = {}
        if "current" in values:
            values["current"] = veil.mask(values["current"], held)
        # the reader's complaint quotes the drawing: masked the same way
        answer, model, ref, _ = self._run(
            template, {**values, "retry": veil.scrub(veil.mask(retry, held)) if retry else retry}
        )
        answer = restore(veil.read(answer), held)
        self._open(board_id)  # locked or deleted while the model worked: the answer is thrown away
        with self._uow() as uow:
            uow.audit.record(
                "board", board_id, "ai_propose", actor="ai",
                details={"model": model, "template": ref},
            )  # fmt: skip
            uow.commit()
        return answer, model


def _without_hidden(text: str) -> tuple[str, int]:
    lines = text.split("\n")
    kept = [line for line in lines if not hidden.holds(line)]
    return "\n".join(kept), len(lines) - len(kept)


def _nothing_left(n: int) -> Exception:
    from ppos.ai.provider import AIOutputError

    return AIOutputError(f"{hidden.left_out(n)} Nothing else was proposed.")


def _unusable() -> Exception:
    from ppos.ai.provider import AIOutputError

    return AIOutputError("The model's answer could not be used. Your text is unchanged: try again.")
