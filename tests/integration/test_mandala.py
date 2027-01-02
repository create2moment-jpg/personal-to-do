"""Mandala charts (B-206)."""

from __future__ import annotations

import pytest
from fastapi.testclient import TestClient

from ppos.bootstrap import Container
from ppos.domain.tasks import TaskStatus
from ppos.shared.errors import ConflictError, NotFoundError, ValidationError


def test_a_part_is_one_cell_and_details_hang_below_it(container: Container) -> None:
    m = container.mandalas
    chart = m.add("  Radar\nmodel ")
    assert chart.topic == "Radar model"
    m.write(chart.id, "3", "Data")
    m.write(chart.id, "3.5", "Ask for the new drives")
    now = m.get(chart.id)
    assert {p: c.text for p, c in now.cells.items()} == {
        "0": "Radar model",
        "3": "Data",
        "3.5": "Ask for the new drives",
    }
    for place in ("9", "0.1", "3.9", "3.", "", "33", "3\n"):
        with pytest.raises(ValidationError):
            m.write(chart.id, place, "x")


def test_a_newer_text_from_another_window_is_not_overwritten(container: Container) -> None:
    m = container.mandalas
    chart = m.add("Topic")
    m.write(chart.id, "1", "here", {"text": ""})
    with pytest.raises(ConflictError):
        m.write(chart.id, "1", "there", {"text": ""})
    m.write(chart.id, "2", "another cell", {"text": ""})  # not in the way of each other
    assert m.get(chart.id).cell("1").text == "here"


def test_a_cell_becomes_one_task(container: Container) -> None:
    m = container.mandalas
    chart = m.add("Radar model")
    m.write(chart.id, "3", "Data")
    m.write(chart.id, "3.5", "Ask for the drives")
    with pytest.raises(ValidationError):
        m.make_task(chart.id, "0")
    with pytest.raises(ValidationError):
        m.make_task(chart.id, "4")
    first = m.make_task(chart.id, "3.5").cell("3.5").task_id
    assert first
    task = container.tasks.get(first)
    assert task.title == "Ask for the drives"
    assert task.description == "From the mandala chart: Radar model › Data"
    with pytest.raises(ConflictError):
        m.make_task(chart.id, "3.5")
    m.write(chart.id, "3.5", "Ask again")
    assert m.get(chart.id).cell("3.5").task_id == first  # the text of a cell can change
    container.tasks.delete(first)
    assert m.make_task(chart.id, "3.5").cell("3.5").task_id not in (None, first)
    m.write(chart.id, "3.5", " ")
    m.write(chart.id, "3.5", "Something else")
    assert m.get(chart.id).cell("3.5").task_id is None


def test_a_step_is_ticked_by_itself_or_with_its_task(container: Container) -> None:
    m, tasks = container.mandalas, container.tasks
    chart = m.add("Topic")
    m.write(chart.id, "1", "Part")
    m.write(chart.id, "1.1", "Step")
    for place in ("0", "1", "1.2"):  # not steps, and one that is not written
        with pytest.raises(ValidationError):
            m.tick(chart.id, place, True)
    assert m.tick(chart.id, "1.1", True).cell("1.1").done
    assert m.write(chart.id, "1.1", "Step, better put").cell("1.1").done

    cell = m.make_task(chart.id, "1.1").cell("1.1")  # it was done: so is the task
    assert cell.done and cell.task_id
    assert tasks.get(cell.task_id).status is TaskStatus.DONE
    assert not m.tick(chart.id, "1.1", False).cell("1.1").done
    back = tasks.get(cell.task_id)  # it was in the backlog, without a day
    assert (back.status, back.scheduled_date) == (TaskStatus.BACKLOG, None)
    tasks.move(cell.task_id, status=TaskStatus.DONE)  # ticked on another page
    assert [x.cell("1.1").done for x in m.all()] == [True]
    tasks.delete(cell.task_id)
    left = m.get(chart.id).cell("1.1")
    assert (left.task_id, left.done) == (None, True)  # what was done stays done
    m.write(chart.id, "1.1", "Step, put again")
    tasks.restore(cell.task_id)
    assert m.get(chart.id).cell("1.1").task_id == cell.task_id  # and it is its task again
    tasks.delete(cell.task_id)
    assert not m.tick(chart.id, "1.1", False).cell("1.1").done
    assert not m.get(chart.id).cell("1.1").done
    m.tick(chart.id, "1.1", True)
    m.write(chart.id, "1.1", "")
    assert not m.write(chart.id, "1.1", "New").cell("1.1").done


def test_removed_charts_can_come_back(container: Container) -> None:
    m = container.mandalas
    chart = m.add("Topic")
    m.write(chart.id, "8.8", "last")
    m.remove(chart.id)
    assert m.all() == []
    with pytest.raises(NotFoundError):
        m.write(chart.id, "1", "x")
    m.restore(chart.id)
    assert [x.cell("8.8").text for x in m.all()] == ["last"]


def test_api_refuses_what_is_too_long(client: TestClient) -> None:
    one = client.post("/api/mandalas", json={}).json()
    assert one["topic"] == ""
    url = f"/api/mandalas/{one['id']}/cells/1"
    assert client.put(url, json={"text": "x" * 201}).status_code == 422
    assert client.put(url, json={"text": "x" * 200}).json()["cells"]["1"]["text"] == "x" * 200
