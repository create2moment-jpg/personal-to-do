"""Mandala charts (B-206): split a hard topic into parts, and the parts into next steps."""

from __future__ import annotations

from collections.abc import Mapping
from typing import Any

from ppos.application.bases import one_line, refuse_stale
from ppos.application.ports import UnitOfWork, UnitOfWorkFactory
from ppos.application.tasks import TaskService
from ppos.domain.mandala import TOPIC, Cell, Mandala, check_place
from ppos.domain.tasks import TaskStatus
from ppos.shared.clock import Clock, new_id
from ppos.shared.errors import ConflictError, NotFoundError, ValidationError


class MandalaService:
    def __init__(self, uow: UnitOfWorkFactory, clock: Clock, tasks: TaskService) -> None:
        self._uow = uow
        self._clock = clock
        self._tasks = tasks

    def all(self) -> list[Mandala]:
        with self._uow.read() as uow:
            return uow.mandalas.all()

    def get(self, chart_id: str) -> Mandala:
        with self._uow.read() as uow:
            return self._require(uow, chart_id)

    def add(self, topic: str) -> Mandala:
        now = self._clock.now()
        chart = Mandala(id=new_id(), created_at=now, updated_at=now)
        chart.cells[TOPIC] = Cell(one_line(topic))
        with self._uow() as uow:
            uow.mandalas.save(chart)
            uow.mandalas.save_cell(chart.id, TOPIC, chart.cells[TOPIC])
            uow.commit()
        return chart

    def write(
        self, chart_id: str, place: str, text: str, base: Mapping[str, Any] | None = None
    ) -> Mandala:
        check_place(place)
        with self._uow() as uow:
            chart = self._require(uow, chart_id)
            cell = chart.cell(place)
            refuse_stale(
                uow, f"mandala:{chart_id}:{place}", base, {"text": text}, cell, {"text": one_line}
            )
            cell.text = one_line(text)
            if not cell.text:  # what is written next is another step; the task itself stays
                cell.task_id, cell.done = None, False
            self._keep(uow, chart, place, cell)
            return chart

    def make_task(self, chart_id: str, place: str) -> Mandala:
        """The cell as a task in the backlog. Another one only when the first is gone."""
        if check_place(place) == TOPIC:
            raise ValidationError("the topic itself is not a task: split it first")
        with self._uow() as uow:
            chart = self._require(uow, chart_id)
            cell = chart.cell(place)
            if not cell.text:
                raise ValidationError("write something in the cell first")
            if cell.task_id:
                raise ConflictError("this cell has a task already")
            above = " › ".join(reversed(chart.above(place)))
            task = self._tasks.create_in(
                uow, cell.text, description=f"From the mandala chart: {above}" if above else ""
            )
            cell.task_id = task.id
            self._keep(uow, chart, place, cell)
            was_done = cell.done
        return self.tick(chart_id, place, True) if was_done else chart

    def tick(self, chart_id: str, place: str, done: bool) -> Mandala:
        """A step is done, or not after all. Its task, if it has one, is ticked instead."""
        if "." not in check_place(place):
            raise ValidationError("a part is done when its steps are")
        with self._uow() as uow:
            chart = self._require(uow, chart_id)
            cell = chart.cell(place)
            if not cell.text:
                raise ValidationError("write something in the cell first")
            task = uow.tasks.get(cell.task_id) if cell.task_id else None
            before = uow.audit.before_done(task.id) if task else None
            if task is None and cell.done != done:
                cell.done = done
                self._keep(uow, chart, place, cell)
        if task is None or (task.status is TaskStatus.DONE) == done:
            return chart
        if done:
            self._tasks.move(task.id, status=TaskStatus.DONE)
        else:  # back to where it was: one from the backlog got today's date when it was ticked
            status, day = before or (TaskStatus.PLANNED, task.scheduled_date)
            self._tasks.move(task.id, status=status, scheduled_date=day, unschedule=day is None)
        return self.get(chart_id)

    def remove(self, chart_id: str) -> None:
        with self._uow() as uow:
            chart = self._require(uow, chart_id)
            chart.removed_at = self._clock.now()
            uow.mandalas.save(chart)
            uow.commit()

    def restore(self, chart_id: str) -> Mandala:
        with self._uow() as uow:
            chart = self._require(uow, chart_id, removed=True)
            chart.removed_at = None
            uow.mandalas.save(chart)
            uow.commit()
            return chart

    def _keep(self, uow: UnitOfWork, chart: Mandala, place: str, cell: Cell) -> None:
        chart.cells[place] = cell
        chart.updated_at = self._clock.now()
        uow.mandalas.save(chart)
        uow.mandalas.save_cell(chart.id, place, cell)
        uow.commit()

    @staticmethod
    def _require(uow: UnitOfWork, chart_id: str, removed: bool = False) -> Mandala:
        chart = uow.mandalas.get(chart_id)
        if chart is None or (chart.removed_at and not removed):  # another window removed it
            raise NotFoundError("mandala chart", chart_id)
        return chart
