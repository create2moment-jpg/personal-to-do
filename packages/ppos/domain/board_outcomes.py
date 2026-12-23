"""Ideas become work (B-059): a part of a board as Markdown, and a note's outline as a mind map."""

from __future__ import annotations

import re
from collections import Counter
from collections.abc import Iterator, Mapping, Sequence
from dataclasses import dataclass, field

from ppos.domain.boards import BoardItem, frame_around, reading_order
from ppos.domain.md_links import LINK

# --------------------------------------------------------------------- a frame -> Markdown

_BLOCK_MARK = re.compile(r"^(\s*)(#{1,6}\s|[>*+\-]\s|`{3}|~{3}|-{3}|={3}|\|)")
_NUMBERED = re.compile(r"^(\s*\d+)([.)]\s)")


def plain_line(line: str) -> str:
    """A line of a sticky that must not turn into a heading, list or code block of its own."""
    line = _NUMBERED.sub(r"\1\\\2", line.strip())
    return _BLOCK_MARK.sub(r"\1\\\2", line)


def inert(text: str) -> str:
    """Words that must not become a picture or a link to a note. The app also reads ``\\[\\[`` as
    a link, so the two brackets are set apart."""
    apart = re.sub(r"\[(?=\\?\[)", "[ ", text)
    return apart.replace("![", "!\\[")


_LINK = re.compile(r"\[([^\[\]\n]+)\]\(((?:https?://|mailto:)[^\s()]+)\)", re.IGNORECASE)
_URL = re.compile(r"(?:https?://|mailto:)[^\s<>\"]+", re.IGNORECASE)
_LOOKS = [
    re.compile(r"(?<!\*)\*\*\*(?=[^\s*])([^*\n]*[^\s*])\*\*\*(?!\*)"),
    re.compile(r"(?<!\*)\*\*(?=\S)([^\n]*?\S)\*\*(?!\*)"),
    re.compile(r"(?<![\w*])\*(?=[^\s*])([^*\n]*[^\s*])\*(?![\w*])"),
    re.compile(r"~~(?=\S)([^\n]*?\S)~~"),
    re.compile(r"<u>(?=\S)([^\n]*?\S)</u>", re.IGNORECASE),
]


def plain_words(text: str) -> str:
    """The words of an item without the marks for bold, italic, underlined and struck out. Lists,
    ticks and the addresses of links are content: they stay readable."""
    text = _LINK.sub(lambda m: m[1] if m[1] == m[2] else f"{m[1]} ({m[2]})", text)
    kept: list[str] = []

    def keep(m: re.Match[str]) -> str:
        # an address may hold any of these characters; marks at its end belong to the words
        url = m[0].rstrip("*~")
        kept.append(url)
        return f"\0{len(kept) - 1}\0{m[0][len(url) :]}"

    text = _URL.sub(keep, text.replace("\0", ""))
    for look in _LOOKS:
        text = look.sub(r"\1", text)
    return re.sub(r"\0(\d+)\0", lambda m: kept[int(m[1])], text)


#: The beginning of a point or an open box. A ticked box says something, so it is not dropped.
START = re.compile(
    r"^[ \t]*(?:[-*][ \t]+(?:\[ \](?:[ \t]+|$)|(?!\[[xX]\]))|\d{1,3}[.)][ \t]+|\[ \](?:[ \t]+|$))"
)
_POINT = re.compile(r"^[ \t]*[-*][ \t]+((?:\[[ xX]\][ \t]+)?)(.*)$")


def _bullet(text: str, depth: int) -> list[str]:
    """The words of an item as a point; bullets and checkboxes in it stay what they are, one level
    below its first line (or on its level when the item is nothing but a list)."""
    lines = [ln for ln in text.split("\n") if ln.strip()] or ["(empty)"]
    pad = "  " * depth
    below = "" if _POINT.match(lines[0]) else "  "
    out: list[str] = []
    in_point = False  # the line before belongs to the item's own words, which may go on
    for ln in lines:
        if mark := _POINT.match(ln):
            out.append(f"{pad}{below}- {mark[1]}{plain_line(mark[2]) or '(empty)'}")
            in_point = False
        elif in_point:
            out[-1] += "  "  # keeps the line break of the sticky
            out.append(f"{pad}  {plain_line(ln)}")
        else:
            out.append(f"{pad}{below if out else ''}- {plain_line(ln)}")
            in_point = True
    return out


def _md_table(text: str) -> list[str]:
    rows = [r.split("\t") for r in text.split("\n")]
    width = max(len(r) for r in rows)

    def row(cells: list[str]) -> str:
        cells = [" ".join(c.split()).replace("|", "\\|") for c in cells]
        return "| " + " | ".join(cells + [""] * (width - len(cells))) + " |"

    return ["", row(rows[0]), "|" + " --- |" * width, *(row(r) for r in rows[1:]), ""]


def comment_targets(items: Sequence[BoardItem]) -> list[tuple[BoardItem, str | None]]:
    """Every comment with the item it is about; an answer to a comment is about the same item."""
    comments = {c.id: c for c in items if c.kind == "comment"}
    out = []
    for c in comments.values():
        on, seen = c.to_id, {c.id}
        while on in comments and on not in seen:
            seen.add(str(on))
            on = comments[str(on)].to_id
        out.append((c, on))
    return out


@dataclass
class BoardMarkdown:
    text: str
    left_out: dict[str, int]  # what has no words to copy: image, drawing, arrow


def items_to_markdown(
    chosen: Sequence[BoardItem],
    everything: Sequence[BoardItem],
    cards: Mapping[str, str],
    frame: BoardItem | None = None,
) -> BoardMarkdown:
    """The words of ``chosen`` items as a Markdown outline, in reading order.

    Frames become headings, arrows become indented points below the item they start from, tables
    stay tables and comments follow the item they are on. ``cards`` holds the text to show for
    each card. ``frame`` is the frame the items came from (its name is the note's title)."""
    boxes = [i for i in chosen if i.kind not in ("connector", "comment") and i is not frame]
    ids = {i.id for i in boxes}
    left: Counter[str] = Counter(i.kind for i in boxes if i.kind in ("image", "drawing"))
    words = {i.id: cards.get(i.id, i.text) for i in boxes}
    points = {i.id: i for i in boxes if i.kind in ("sticky", "text", "shape", "card")}
    notes: dict[str | None, list[str]] = {}
    chosen_ids = {i.id for i in chosen}
    arrows = {
        a.id for a in everything if a.kind == "connector" and {a.from_id, a.to_id} <= ids
    }  # a comment on an arrow between the items belongs to them
    for c, on in comment_targets(everything):
        if c.text.strip() and (on in ids or on in arrows or c.id in chosen_ids):
            notes.setdefault(on if on in ids else None, []).append(f"Comment: {c.text}")
    out_of: dict[str, list[tuple[str, str]]] = {}
    has_parent: set[str] = set()
    for a in everything:
        if a.kind != "connector" or a.from_id not in ids:
            continue
        if a.from_id in points and a.to_id in points:
            out_of.setdefault(str(a.from_id), []).append((str(a.to_id), a.text.strip()))
            has_parent.add(str(a.to_id))
        else:
            left["arrow"] += 1
    frames = [i for i in boxes if i.kind == "frame"]
    where: dict[str | None, list[BoardItem]] = {}
    for i in boxes:
        parent = frame_around(i, frames)
        where.setdefault(parent.id if parent else None, []).append(i)
    order = {i.id: n for n, i in enumerate(reading_order(boxes))}
    done: set[str] = set()
    lines: list[str] = []

    def point(item_id: str, depth: int, label: str = "") -> None:
        stack = [(item_id, depth, label, False)]
        while stack:
            iid, d, lab, again = stack.pop()
            text = words[iid] if words[iid].strip() else "(empty)"
            if (
                again or iid in done
            ):  # reached by a second arrow: name it, do not repeat what follows
                lines.extend(_bullet(f"→ {lab + ': ' if lab else ''}{text}", d))
                continue
            done.add(iid)
            lines.extend(_bullet(f"{lab}: {text}" if lab else text, d))
            for extra in notes.get(iid, []):
                lines.extend(_bullet(extra, d + 1))
            below = sorted(out_of.get(iid, []), key=lambda t: order[t[0]], reverse=True)
            stack.extend((to, d + 1, lab2, to in done) for to, lab2 in below)

    def section(parent: str | None, level: int) -> None:
        mine = reading_order(where.get(parent, []))
        here = [i for i in mine if i.id in points]
        # first what no arrow points at, then what is left (arrows in a circle)
        for i in [i for i in here if i.id not in has_parent] + here:
            if i.id not in done and (words[i.id].strip() or i.id in out_of or i.id in notes):
                point(i.id, 0)
        for t in mine:
            if t.kind == "table" and t.text.strip():
                lines.extend(_md_table(t.text))
            if t.kind not in ("sticky", "text", "shape", "card"):
                for extra in notes.get(t.id, []):
                    lines.extend(_bullet(extra, 0))
        for f in mine:
            if f.kind == "frame":
                name = " ".join(f.text.split()) or "Frame"
                lines.extend(["", f"{'#' * min(level, 6)} {name}", ""])
                section(f.id, level + 1)

    section(None, 2)
    for extra in notes.get(None, []):
        lines.extend(_bullet(extra, 0))
    text = re.sub(r"\n{3,}", "\n\n", "\n".join(lines)).strip("\n")
    return BoardMarkdown(text, dict(left))


# --------------------------------------------------------------------- a note -> a mind map

_FRONT = re.compile(r"\A---\r?\n.*?\r?\n(?:---|\.\.\.)[ \t]*(?:\r?\n|\Z)", re.DOTALL)
_HEADING = re.compile(r"^ {0,3}(#{1,6})\s+(.*?)\s*#*\s*$")
_ITEM = re.compile(r"^(\s*)(?:[-*+]|\d{1,4}[.)])\s+(.*)$")
_FENCE = re.compile(r"^\s*(`{3,}|~{3,})")
_CHECK = re.compile(r"^\[[ xX]\]\s+")
# the link that ties a line to its task (B-120): not words of the note
_TIE = re.compile(r"\[task\]\(#/task/[^)]*\)")


def _words(md: str) -> str:
    """Markdown inline text as plain words."""
    s = _TIE.sub("", _CHECK.sub("", md))
    s = re.sub(r"!\[\[[^\]]*\]\]", "", s)  # an embedded picture or file
    s = LINK.sub(r"\1", re.sub(r"!\[(?:\\.|[^\]\\])*\]\([^)]*\)", "", s))
    s = re.sub(r"\\([\[\]|])", r"\1", s)
    s = re.sub(r"!?\[\[([^\]|]*)\|([^\]]*)\]\]", r"\2", s)
    s = re.sub(r"!?\[\[([^\]]*)\]\]", r"\1", s)
    s = re.sub(r"(?<!\\)(?:\*\*|__|~~|`|==)", "", s)
    s = re.sub(r"(?<![\w\\])[*_](?=\S)|(?<=[^\s\\])[*_](?!\w)", "", s)
    s = re.sub(r"\\([\\`*_{}()#+\-.!<>~$])", r"\1", s)
    return " ".join(s.split())


@dataclass
class Point:
    text: str
    children: list[Point] = field(default_factory=list)

    def walk(self) -> Iterator[Point]:
        yield self
        for c in self.children:
            yield from c.walk()


@dataclass
class Outline:
    root: Point
    left_out: int  # lines that are neither a heading nor a list item (running text, code, tables)
    too_deep: int  # points below the deepest level asked for

    @property
    def count(self) -> int:
        return sum(1 for _ in self.root.walk())


def parse_outline(title: str, body: str, levels: int, headings_only: bool = False) -> Outline:
    """A note's headings and lists (or its headings only) as a tree under its title."""
    root = Point(" ".join(title.split()) or "Untitled")
    stack: list[tuple[int, int, Point]] = [(0, 0, root)]  # (rank, depth, point)
    left_out = too_deep = 0
    fence = ""
    last: Point | None = None  # the list item a following indented line belongs to
    for line in _FRONT.sub("", body, count=1).replace("\t", "    ").splitlines():
        mark = _FENCE.match(line)
        if fence or mark:
            left_out += 1
            if mark and not fence:
                fence = mark.group(1)
            elif mark and mark.group(1)[0] == fence[0] and len(mark.group(1)) >= len(fence):
                fence = ""
            last = None
            continue
        if not line.strip():
            last = None
            continue
        heading, item = _HEADING.match(line), _ITEM.match(line)
        if headings_only and item:
            last = None
            continue
        if heading:
            rank, text = len(heading.group(1)), _words(heading.group(2))
        elif item:
            rank, text = 10 + len(item.group(1)), _words(item.group(2))
        elif last is not None and line[0] == " ":
            last.text = f"{last.text} {_words(line)}".strip()
            continue
        else:
            left_out += 1
            last = None
            continue
        last = None
        if not text:
            continue
        if heading and len(stack) == 1 and not root.children and text == root.text:
            continue  # the note repeats its title as the first heading
        while stack[-1][0] >= rank:
            stack.pop()
        depth = stack[-1][1] + 1
        point = Point(text)
        if depth > levels:
            too_deep += 1
        else:
            stack[-1][2].children.append(point)
            last = point if item else None
        stack.append((rank, depth, point))
    return Outline(root, left_out, too_deep)


NODE_W = 180.0
GAP_X = 80.0  # the same distances as the editor's "Mind map layout"
GAP_Y = 24.0


@dataclass(frozen=True)
class Node:
    point: Point
    parent: int | None  # index into the list of nodes
    depth: int
    x: float
    y: float
    w: float
    h: float


def _height(text: str) -> float:
    return min(220.0, 60.0 + 20.0 * (len(text) // 24))


def layout_mindmap(root: Point, x: float, y: float) -> list[Node]:
    """Places the tree to the right of its root; (x, y) is the top left of the whole map."""
    nodes: list[Node] = []

    def tall(p: Point) -> float:
        below = sum(tall_of(c) for c in p.children) + GAP_Y * max(0, len(p.children) - 1)
        return max(_height(p.text), below)

    known: dict[int, float] = {}

    def tall_of(p: Point) -> float:
        if id(p) not in known:
            known[id(p)] = tall(p)
        return known[id(p)]

    def put(p: Point, parent: int | None, depth: int, top: float) -> None:
        h, block = _height(p.text), tall_of(p)
        me = len(nodes)
        nx = x + depth * (NODE_W + GAP_X)
        nodes.append(Node(p, parent, depth, nx, top + (block - h) / 2, NODE_W, h))
        below = sum(tall_of(c) for c in p.children) + GAP_Y * max(0, len(p.children) - 1)
        at = top + (block - below) / 2
        for c in p.children:
            put(c, me, depth + 1, at)
            at += tall_of(c) + GAP_Y

    put(root, None, 0, y)
    return nodes


# --------------------------------------------------------------------- places for new items


def grid(
    sizes: Sequence[tuple[float, float]], columns: int, gap: float = 20.0
) -> list[tuple[float, float]]:
    """Top-left corners for boxes laid out in rows of ``columns``, starting at (0, 0)."""
    wide = max((w for w, _ in sizes), default=0.0) + gap
    out: list[tuple[float, float]] = []
    y = row_h = 0.0
    for n, (_, h) in enumerate(sizes):
        if n and n % columns == 0:
            y += row_h + gap
            row_h = 0.0
        out.append(((n % columns) * wide, y))
        row_h = max(row_h, h)
    return out


def free_corner(items: Sequence[BoardItem], gap: float = 80.0) -> tuple[float, float]:
    """A place right of everything on the board, level with its top: nothing is covered."""
    boxes = [i for i in items if i.kind not in ("connector", "comment")]
    if not boxes:
        return 0.0, 0.0
    return max(i.x + i.w for i in boxes) + gap, min(i.y for i in boxes)


def card_size(item: BoardItem, others: Sequence[BoardItem]) -> tuple[float, float]:
    """How large the card in the place of ``item`` is: large enough to read, but it does not grow
    over a neighbour that ``item`` did not touch."""

    def meets(o: BoardItem, w: float, h: float) -> bool:
        across = item.x < o.x + o.w and o.x < item.x + w
        return across and item.y < o.y + o.h and o.y < item.y + h

    near = [o for o in others if not meets(o, item.w, item.h)]
    wide, high = max(item.w, 220.0), max(item.h, 90.0)
    for w, h in ((wide, high), (wide, item.h), (item.w, high)):
        if not any(meets(o, w, h) for o in near):
            return w, h
    return item.w, item.h
