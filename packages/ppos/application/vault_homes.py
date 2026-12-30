"""The homes of notes in a Markdown vault: folders on the way out, homes on the way back.

A note's folder is its home ("Areas/Career/Feedback/…"), with the owner's names, so the vault is
organised in any Markdown app. Front matter says the same exactly (``ppos_home`` and its path):
folder names lose characters a file system forbids, and the homes may have other names where the
vault is imported. A file that was put into another folder since then goes where it was put.
"""

from __future__ import annotations

import re
import unicodedata
from collections.abc import Callable
from dataclasses import dataclass

from ppos.application.note_homes import SEPARATOR, Describer
from ppos.application.ports import UnitOfWork, UnitOfWorkFactory
from ppos.domain.note_homes import (
    MAX_AREA_DEPTH,
    MAX_NAME,
    AreaTree,
    NoteArea,
    NoteHome,
    Placement,
)
from ppos.domain.notes import Note
from ppos.domain.projects import Project
from ppos.shared.clock import Clock, new_id

# other names people give these folders in their own vaults
_ALIASES = {
    "projects": NoteHome.PROJECT,
    "areas": NoteHome.AREA,
    "resources": NoteHome.LIBRARY,
    "library": NoteHome.LIBRARY,
    "archive": NoteHome.ARCHIVE,
    "archives": NoteHome.ARCHIVE,
    "inbox": NoteHome.INBOX,
}
_NUMBERED = re.compile(r"^[\d\s._()-]+")  # "1 - Projects", "02_Areas"
INBOX = Placement(NoteHome.INBOX)


def _nfc(text: str) -> str:
    """One spelling for "é": a zip made on a Mac may write it as "e" and an accent."""
    return unicodedata.normalize("NFC", text)


def _key(name: str) -> str:
    return _nfc(name).casefold()


@dataclass(frozen=True)
class WantedHome:
    """The home a file asks for. ``path``: the project's name, or the area's names from the top."""

    home: NoteHome
    path: tuple[str, ...] = ()
    id: str | None = None  # the project or area, when it still exists here
    origin: NoteHome | None = None  # archived: where the note came from


@dataclass
class HomeFolder:
    folder: str  # in the zip: "Areas/Career/Feedback"
    front: list[str]  # front-matter lines


# the folder a vault has for the note folders, whatever the app calls that place now
_VAULT_AREAS = "Areas"


def _vault_names(uow: UnitOfWork) -> dict[NoteHome, str]:
    """The homes as folders of a vault: the owner's own names, else the names vaults always had."""
    names = dict(Describer(uow).names)
    if NoteHome.AREA.value not in uow.note_homes.names():
        names[NoteHome.AREA] = _VAULT_AREAS
    return names


class HomeFolders:
    """Export: each note's folder and what its front matter says about its home."""

    def __init__(self, uow: UnitOfWork, safe: Callable[[str], str]) -> None:
        self._names = _vault_names(uow)
        self._tree = AreaTree(uow.note_homes.areas())
        self._projects = {p.id: p for p in uow.projects.find(include_archived=True)}
        self._safe = safe
        self._folders: dict[tuple[str, str], str] = {}  # (parent folder, id) -> folder
        self._used: set[str] = set()

    def of(self, note: Note) -> HomeFolder:
        home = NoteHome(note.home)
        root = self._folder("", home.value, self._names[home])
        folder = root
        path, place_id = self._path(note)
        if home == NoteHome.PROJECT and place_id:
            folder = self._folder(root, place_id, path[0])
        elif home == NoteHome.AREA and place_id:
            for area_id in self._tree.trail(place_id):
                folder = self._folder(folder, area_id, self._tree.by_id[area_id].name)
        front = [f"ppos_home: {home.value}"]
        if home == NoteHome.ARCHIVE and path:
            front.append(f"ppos_home_from: {'project' if note.project_id else 'area'}")
        if path:
            front += ["ppos_home_path:", *(f"  - {_quoted(name)}" for name in path)]
            front.append(f"ppos_home_id: {place_id}")
        front.append(f"ppos_folder: {_quoted(folder)}")
        return HomeFolder(folder, front)

    def _path(self, note: Note) -> tuple[list[str], str | None]:
        if note.project_id and note.project_id in self._projects:
            return [self._projects[note.project_id].name], note.project_id
        path = self._tree.path(note.area_id)
        return path, note.area_id if path else None

    def _folder(self, parent: str, key: str, name: str) -> str:
        """One folder per place: two places never share one, whatever their names become."""
        if (parent, key) not in self._folders:
            base = f"{parent}/{self._safe(name)}" if parent else self._safe(name)
            folder, i = base, 2
            while folder.casefold() in self._used:
                folder, i = f"{base} ({i})", i + 1
            self._used.add(folder.casefold())
            self._folders[(parent, key)] = folder
        return self._folders[(parent, key)]


def _quoted(s: str) -> str:
    return '"' + s.replace("\\", "\\\\").replace('"', '\\"') + '"'


def wanted_home(
    folders: list[str], meta: dict[str, object], names: dict[NoteHome, str]
) -> WantedHome:
    """The home a file asks for: what its front matter says, unless it was put elsewhere since."""
    raw = str(meta.get("ppos_home") or "")
    if raw in NoteHome._value2member_map_:
        written = [_key(p) for p in str(meta.get("ppos_folder") or "").split("/") if p]
        here = [_key(p) for p in folders]
        # a zip may hold the vault inside a folder of its own; a single file has no folders at all
        if not written or not folders or here[-len(written) :] == written:
            path = meta.get("ppos_home_path")
            origin = str(meta.get("ppos_home_from") or "")
            return WantedHome(
                NoteHome(raw),
                tuple(_nfc(str(p)) for p in path) if isinstance(path, list) else (),
                str(meta["ppos_home_id"]) if meta.get("ppos_home_id") else None,
                NoteHome(origin) if origin in ("project", "area") else None,
            )
    return _from_folders(folders, names)


def _from_folders(folders: list[str], names: dict[NoteHome, str]) -> WantedHome:
    """``Projects/<name>/…``, ``Areas/<a>/<b>/…``, ``Library/…``: also in a vault made elsewhere.
    Anything else goes to the Inbox, to be sorted by its owner."""
    known = {**_ALIASES, **{_key(name): home for home, name in names.items()}}
    for i, folder in enumerate(folders[:2]):  # the vault may sit inside a folder of its own
        key = _key(folder.strip())
        home = known.get(key) or known.get(_NUMBERED.sub("", key))
        if home is None:
            continue
        below = tuple(_nfc(" ".join(f.split()))[:MAX_NAME] for f in folders[i + 1 :] if f.strip())
        if home == NoteHome.PROJECT:
            return WantedHome(home, below[:1]) if below else WantedHome(NoteHome.INBOX)
        if home == NoteHome.AREA:
            return WantedHome(home, below[:MAX_AREA_DEPTH]) if below else WantedHome(NoteHome.INBOX)
        return WantedHome(home)
    return WantedHome(NoteHome.INBOX)


class HomeFinder:
    """Import: turns the home a file asks for into a real one, making a project or area that is
    not here yet. ``made`` lists those; a dry run lists them without making them."""

    def __init__(self, uow_factory: UnitOfWorkFactory, clock: Clock) -> None:
        self._uow = uow_factory
        self._clock = clock
        self.made: list[str] = []
        with uow_factory.read() as uow:
            self.names = Describer(uow).names
            self.vault_names = _vault_names(uow)
            self._projects = uow.projects.find(include_archived=True)
            self._areas = uow.note_homes.areas()

    def find(self, want: WantedHome, *, dry_run: bool) -> Placement:
        if want.home == NoteHome.PROJECT:
            project = self._project(want, make=True, dry_run=dry_run)
            return Placement(NoteHome.PROJECT, project_id=project) if project else INBOX
        if want.home == NoteHome.AREA:
            area = self._area(want, make=True, dry_run=dry_run)
            return Placement(NoteHome.AREA, area_id=area) if area else INBOX
        if want.home == NoteHome.ARCHIVE and want.origin:
            # where it came from is only a memory: nothing is made for it
            if want.origin == NoteHome.PROJECT:
                return Placement(NoteHome.ARCHIVE, self._project(want, make=False, dry_run=dry_run))
            area = self._area(want, make=False, dry_run=dry_run)
            return Placement(NoteHome.ARCHIVE, area_id=area)
        return Placement(want.home)

    def _project(self, want: WantedHome, *, make: bool, dry_run: bool) -> str | None:
        if any(p.id == want.id for p in self._projects):
            return want.id
        name = _nfc(" ".join(want.path[0].split())) if want.path else ""
        if not name:
            return None
        same = [p for p in self._projects if _key(p.name) == _key(name)]
        same.sort(key=lambda p: p.status.value == "archived")  # an active one first
        if same or not make:
            return same[0].id if same else None
        now = self._clock.now()
        project = Project(new_id(), name, now, now)
        if not dry_run:
            with self._uow() as uow:
                uow.projects.add(project)
                uow.audit.record("project", project.id, "create", details={"from": "import"})
                uow.commit()
        self._projects.append(project)
        self.made.append(f"{self.names[NoteHome.PROJECT]}{SEPARATOR}{name}")
        return project.id

    def _area(self, want: WantedHome, *, make: bool, dry_run: bool) -> str | None:
        if any(a.id == want.id for a in self._areas):
            return want.id
        parent: str | None = None
        for raw in want.path[:MAX_AREA_DEPTH]:
            name = _nfc(" ".join(raw.split()))[:MAX_NAME]
            beside = [a for a in self._areas if a.parent_id == parent]
            found = next((a for a in beside if _key(a.name) == _key(name)), None)
            if found is None:
                if not make or not name:
                    return None
                now = self._clock.now()
                last = max((a.position for a in beside), default=0.0)
                found = NoteArea(new_id(), name, now, now, parent, last + 1)
                if not dry_run:
                    with self._uow() as uow:
                        uow.note_homes.save_area(found)
                        uow.commit()
                self._areas.append(found)
                path = AreaTree(self._areas).path(found.id)
                self.made.append(SEPARATOR.join([self.names[NoteHome.AREA], *path]))
            parent = found.id
        return parent
