"""Placeholders in a template's code are part of the code (B-124 fills them in later)."""

from ppos.domain.note_content import insert
from ppos.domain.wikilinks import render_template

BODY = "\n".join(
    [
        "{{title}} `{{title}}` ``a ` {{title}}`` {{date}}",
        "```sh",
        "echo {{title}}",
        "```",
        "- item",
        "  ```",
        "  {{date}}",
        "  ```",
        "> ~~~",
        "> {{time}}",
        "> ~~~",
        "",
        "    {{weekday}} indented",
        "",
        "- list",
        "",
        "    {{title}} in the list",
        "after \\`{{title}}\\`",
    ]
)
WANT = "\n".join(
    [
        "T `{{title}}` ``a ` {{title}}`` D",
        "```sh",
        "echo {{title}}",
        "```",
        "- item",
        "  ```",
        "  {{date}}",
        "  ```",
        "> ~~~",
        "> {{time}}",
        "> ~~~",
        "",
        "    {{weekday}} indented",
        "",
        "- list",
        "",
        "    T in the list",
        "after \\`T\\`",
    ]
)


def test_code_keeps_its_braces() -> None:
    values = {"title": "T", "date": "D", "time": "H", "weekday": "W"}
    assert render_template(BODY, values) == WANT


def test_indented_text_does_not_join_a_list_above() -> None:
    note = "- one\n- two\n"
    assert insert(note, "  from\n  the pad") == "- one\n- two\n\nfrom\nthe pad\n"
    assert insert(note, "   first\nrest") == "- one\n- two\n\nfirst\nrest\n"
    assert insert(note, "    code\n      more") == "- one\n- two\n\n```\ncode\n  more\n```\n"
    assert insert("- one\n\n  more of it\n", "  x").endswith("more of it\n\nx\n")
    assert insert("text\n", "  kept") == "text\n\n  kept\n"
