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

    def draft(self, board_id: str, wish: str, current: str, error: str) -> tuple[str, str]:
        """(diagram text, model). ``error``: what the reader found wrong with the last answer."""
        if not wish.strip():
            raise ValidationError("say what to draw")
        answer, model = self._ask(
            board_id, DRAW_TEMPLATE, {"wish": wish.strip(), "current": current}, error
        )
        text = draft_text(answer)
        if text is None:
            raise _unusable()
        return text, model

    def suggest(self, board_id: str, current: str, error: str) -> tuple[list[tuple[str, str]], str]:
        """([(what is better, diagram text)], model)."""
        if not current.strip():
            raise ValidationError("there is no drawing to improve yet")
        answer, model = self._ask(board_id, SUGGEST_TEMPLATE, {"current": current}, error)
        return proposals(answer), model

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
        # locked names become words that stand for them, and come back in the drawing
        veil = veil_now(self._uow)
        held: dict[str, str] = {}
        if "current" in values:
            values["current"], held = veil.mask(values["current"])
        answer, model, ref, _ = self._run(
            template, {**values, "retry": veil.scrub(retry) if retry else retry}
        )
        answer = restore(answer, held)
        self._open(board_id)  # locked or deleted while the model worked: the answer is thrown away
        with self._uow() as uow:
            uow.audit.record(
                "board", board_id, "ai_propose", actor="ai",
                details={"model": model, "template": ref},
            )  # fmt: skip
            uow.commit()
        return answer, model


def _unusable() -> Exception:
    from ppos.ai.provider import AIOutputError

    return AIOutputError("The model's answer could not be used. Your text is unchanged: try again.")
