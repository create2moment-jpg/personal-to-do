"""Making the page again (B-180): pressed twice it changes nothing, and what was agreed in the
conversation is never touched, whatever was done to the page and in the app before."""

from __future__ import annotations

import random

from ppos.domain.dialogues import (
    AGREED,
    Agreement,
    Change,
    Content,
    Item,
    add_to_page,
    new_page,
    now_written,
    own_lines,
)

WORDS = ["alpha", "and safer", "A course", "trusted releases", "What is L5?", "Who decides?"]
ITEM_TEXTS = ("changed", "learned", "next")


def typed(r: random.Random, most: int = 3) -> str:
    return "\n".join(r.choice(WORDS) for _ in range(r.randint(0, most)))


def in_app(r: random.Random, content: Content, n: int) -> None:
    what = r.choice(["field", "field", "field", "ask", "agree", "add", "remove", "text"])
    item = r.choice(content.items) if content.items else None
    if what == "add" or item is None:
        kind = r.choice(["own", "own", "task"])
        content.items.append(Item(f"i{n}", kind, f"r{n}", r.choice(WORDS)))
    elif what == "field":
        setattr(item, r.choice(ITEM_TEXTS), typed(r))
    elif what == "text":
        item.text = r.choice(WORDS)
    elif what == "remove":
        content.items.remove(item)
    else:
        setattr(content, what, typed(r))


def on_page(r: random.Random, body: str) -> str:
    lines = body.split("\n")
    at = r.randrange(len(lines))
    what = r.choice(
        ["delete", "change", "indent", "outdent", "move", "type", "tick", "head", "rename"]
    )
    line = lines[at]
    if what == "delete":
        del lines[at]
    elif what == "change" and line.strip():
        lines[at] = f"{line} by hand"
    elif what == "indent":
        lines[at] = f"  {line}"
    elif what == "outdent":
        lines[at] = line.removeprefix("  ")
    elif what == "move":
        del lines[at]
        lines.insert(r.randrange(len(lines) + 1), line)
    elif what == "type":
        lines.insert(at, r.choice(["", "- ", "  - ", "- [ ] "]) + r.choice(WORDS))
    elif what == "tick":
        lines[at] = line.replace("- ", "- [x] ", 1)
    elif what == "head":
        lines.insert(at, r.choice(["### Mine", "## What I bring", f"## {AGREED}"]))
    elif line.startswith("## "):
        lines[at] = f"{line} (mine)"
    return "\n".join(lines) or "x"


def agreed(body: str) -> list[str]:
    lines = body.split("\n")
    return [lines[i] for i in sorted(own_lines(body, AGREED)) if lines[i].strip()]


def press(content: Content, body: str, before: list[Agreement]) -> str:
    change: Change = add_to_page(body, content, before)
    record = now_written(content, before, change)
    content.written, content.seen, content.older = record.written, record.seen, record.older
    return change.body


def test_pressed_again_after_750_random_edits_nothing_changes() -> None:
    steps = 0
    for seed in range(50):
        r = random.Random(seed)
        content = Content(salt="k")
        in_app(r, content, 0)
        before = [Agreement("A course", "open")] if seed % 3 == 0 else []
        made = new_page("A talk.", content, before)
        record = now_written(content, before, made)
        content.written, content.seen = record.written, record.seen
        body = f"{made.body}\nWhat is L5?\n- A course\n- alpha\n"  # written under "Agreed"
        for n in range(1, 16):
            steps += 1
            for _ in range(r.randint(1, 2)):
                in_app(r, content, n * 10 + _)
                body = on_page(r, body)
            held = agreed(body)
            body = press(content, body, before)
            after = agreed(body)
            # (a part added at the end of a page without that heading can follow it)
            assert after[: len(held)] == held, (seed, n, held, after)
            again = press(content, body, before)
            assert again == body, (seed, n, body, again)
    assert steps == 750
