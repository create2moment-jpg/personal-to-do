"""Download a board as PowerPoint. The deck is made from what the browser sends; nothing is kept."""

from __future__ import annotations

from typing import Annotated, Literal

from fastapi import APIRouter, HTTPException, Response
from pydantic import BaseModel, ConfigDict, Field

from ppos.shared.errors import PposError
from ppos_api.deps import ContainerDep

router = APIRouter(prefix="/api/board-export", tags=["boards"])

MIME = "application/vnd.openxmlformats-officedocument.presentationml.presentation"
Coord = Annotated[float, Field(ge=-4_000_000, le=4_000_000, allow_inf_nan=False)]
Size = Annotated[float, Field(ge=0, le=8_000_000, allow_inf_nan=False)]
Hex = Annotated[str, Field(pattern=r"^#?[0-9a-fA-F]{6}$")]
Text = Annotated[str, Field(max_length=10_000)]


class Run(BaseModel):
    t: Text
    b: bool = False
    i: bool = False
    u: bool = False
    s: bool = False
    href: Annotated[str, Field(max_length=2000)] | None = None


class Para(BaseModel):
    runs: list[Run] = Field(max_length=2000)
    mark: Literal["bullet", "number", "check"] | None = None
    label: Annotated[str, Field(max_length=20)] | None = None
    indent: int = Field(default=0, ge=0, le=100)
    done: bool = False


class TextIn(BaseModel):
    paras: list[Para] = Field(max_length=10_000)
    size: float = Field(gt=0, le=1000)
    bold: bool = False
    color: Hex | None = None
    align: Literal["left", "center", "right"] = "left"
    valign: Literal["top", "middle", "bottom"] = "top"
    font: Literal["sans", "serif", "mono", "hand"] = "sans"
    inset: float = Field(default=0, ge=0, le=1000)
    rtl: bool = False


class Box(BaseModel):
    x: Coord
    y: Coord
    w: Size
    h: Size


class Item(Box):
    model_config = ConfigDict(extra="forbid")

    type: Literal["shape", "line", "table", "picture"]
    x: Coord = 0
    y: Coord = 0
    w: Size = 0
    h: Size = 0
    id: Annotated[str, Field(max_length=80)] | None = None
    geom: (
        Literal[
            "rect",
            "round",
            "ellipse",
            "diamond",
            "cylinder",
            "cloud",
            "document",
            "hexagon",
            "parallelogram",
            "triangle",
            "callout",
            "none",
        ]
        | None
    ) = None
    fill: Hex | None = None
    line: Hex | None = None
    line_width: float = Field(default=1, ge=0, le=100)
    radius: float = Field(default=8, ge=0, le=1000)
    text: TextIn | None = None
    label: bool = False  # written last: an arrow's words
    # lines
    points: list[tuple[Coord, Coord]] = Field(default=[], max_length=5000)
    arrow: bool = False
    color: Hex | None = None
    width: float = Field(default=2, ge=0, le=100)
    dash: bool = False
    opacity: float = Field(default=1, ge=0, le=1)  # a marker stroke
    start_arrow: bool = False
    end_arrow: bool = False
    from_: str | None = Field(default=None, alias="from", max_length=80)
    to: Annotated[str, Field(max_length=80)] | None = None
    # tables
    rows: list[list[Text]] = Field(default=[], max_length=200)
    widths: list[float] = Field(default=[], max_length=50)
    header: bool = False
    header_fill: Hex = "E6E6EA"
    # pictures: the name of a file of the board's own pictures
    name: Annotated[str, Field(max_length=100)] | None = None
    # or the picture itself as a PNG data URL (an icon, which has no file)
    data: Annotated[str, Field(max_length=400_000, pattern=r"^data:image/png;base64,")] | None = (
        None
    )


class SlideIn(BaseModel):
    title: Annotated[str, Field(max_length=1000)] = ""
    notes: Annotated[str, Field(max_length=20_000)] = ""
    box: Box
    items: list[Item] = Field(max_length=5000)


class DeckIn(BaseModel):
    title: Annotated[str, Field(max_length=200)] = ""
    slides: list[SlideIn] = Field(min_length=1, max_length=200)


@router.post("/pptx", response_class=Response, responses={200: {"content": {MIME: {}}}})
def board_pptx(body: DeckIn, c: ContainerDep) -> Response:
    try:  # only here: the app must start when the packages were not brought up to date yet
        from ppos.infrastructure.pptx_export import build_pptx
    except ImportError as e:
        raise HTTPException(503, "PowerPoint export needs a new package: run ppos refresh") from e
    deck = body.model_dump(by_alias=True)

    def image(name: str) -> bytes:
        try:
            return c.boards.image(name)[0]
        except PposError as e:  # a picture that is gone: the slide says "image" in its place
            raise LookupError(name) from e

    return Response(content=build_pptx(deck, image), media_type=MIME)
