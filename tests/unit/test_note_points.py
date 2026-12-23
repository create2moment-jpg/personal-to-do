"""Reading checklist lines out of a note (B-121)."""

from ppos.domain.note_points import points, ticked
from ppos.domain.task_links import without_links

BODY = """---
todo:
- [ ] front matter
---
- [ ] first
## Actions for [[Ana]]
- [x] done already
* [ ] **Send** the figures to [[Ana Lima|Ana]] [task](#/task/abc)
    1. [ ] nested
> - [ ] quoted\r
- [ ]
- [ ] [task](#/task/only)
not [ ] a box
```
- [ ] in code
```
"""


def test_the_checklist_lines() -> None:
    found = points(BODY)
    assert [(p.position, p.text, p.done) for p in found] == [
        (0, "first", False),
        (1, "done already", True),
        (2, "Send the figures to Ana", False),
        (3, "nested", False),
        (4, "quoted", False),
    ]
    assert found[0].heading == "" and found[2].heading == "Actions for Ana"
    assert (found[2].task, found[2].names) == ("abc", ("ana lima",))
    assert points("no list [here]") == []


def test_a_tick_changes_one_letter() -> None:
    for p in points(BODY):
        if p.done:
            continue
        new = ticked(BODY, p)
        diff = [i for i, (a, b) in enumerate(zip(BODY, new, strict=True)) if a != b]
        assert diff == [p.box_at] and BODY[p.box_at] == " " and new[p.box_at] == "x"


def test_search_text_is_without_task_links() -> None:
    assert without_links("a [task](#/task/x) b `[task](#/task/y)`") == "a  b `[task](#/task/y)`"
