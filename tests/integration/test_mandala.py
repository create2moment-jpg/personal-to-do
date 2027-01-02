"""Mandala charts (B-206)."""

from __future__ import annotations

import pytest
from fastapi.testclient import TestClient

from ppos.bootstrap import Container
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
