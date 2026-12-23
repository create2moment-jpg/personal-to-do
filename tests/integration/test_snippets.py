"""Commands with blanks: the shared rules, and what Ctrl+K "Commands" lists."""

from __future__ import annotations

import json
from pathlib import Path

import pytest

from ppos.domain.blanks import code_blocks, fill_blanks, parse_blanks

CASES = json.loads((Path(__file__).parents[1] / "fixtures" / "blanks.json").read_text())


@pytest.mark.parametrize("case", CASES, ids=[c["text"] for c in CASES])
def test_blank_rules_match_the_browser(case: dict) -> None:
    assert [b.name for b in parse_blanks(case["text"])] == case["names"]
    assert fill_blanks(case["text"], case["values"]) == case["filled"]


def test_code_blocks() -> None:
    md = (
        "text `{{no}}`\n\n```bash\nssh {{h}}\n```\n\n- item\n\n  ~~~\n  git log\n    -p\n  ~~~\n\n"
        "> [!tip]\n> ```\n> curl {{u}}\n> ```\n\n"
        "```mermaid\nA{{x}}\n```\n\n````\n```\ninner\n```\n````\n"
    )
    assert list(code_blocks(md)) == ["ssh {{h}}", "git log\n  -p", "curl {{u}}", "```\ninner\n```"]


def test_list_leaves_locked_notes_out_and_follows_blanks_and_stars(client) -> None:
    def note(title: str, body: str) -> str:
        r = client.post("/api/notes", json={"title": title, "body": body, "kind": "general"})
        assert r.status_code < 300, r.text
        return r.json()["id"]

    note("Blanks", "```\nssh {{host}}\n```\n\n```\nls\n```")
    starred = note("Starred", "```\nuptime\n```")
    note("Plain", "```\nwhoami\n```")
    note("No block", "ssh {{host}}")
    secret = note("Secret", "```\nmysql -p{{password}}\n```")
    assert client.put(f"/api/notes/{starred}/star").status_code == 200
    assert (
        client.post("/api/lock/setup", json={"password": "the same words twice"}).status_code < 300
    )
    assert client.post(f"/api/notes/{secret}/lock").status_code < 300

    found = client.get(
        "/api/snippets"
    ).json()  # unlocked right now: a locked note still is not listed
    assert [(s["title"], s["text"]) for s in found] == [
        ("Starred", "uptime"),
        ("Blanks", "ssh {{host}}"),
    ]
