"""Notes: the trash list, tags, titles, the graph, connections, files and imports."""

from __future__ import annotations

from ppos_api.answers import Answer


class DeletedNoteOut(Answer):
    id: str
    title: str
    deleted_at: str
    locked: bool


class NoteTrashOut(Answer):
    items: list[DeletedNoteOut]
    total: int
    snapshot: str


class TrashEmptiedOut(Answer):
    removed: int
    skipped: int


class NoteTagOut(Answer):
    tag: str
    count: int


class NoteTitleOut(Answer):
    id: str
    title: str
    kind: str
    updated_at: str


class GraphNodeOut(Answer):
    id: str
    title: str
    kind: str
    ghost: bool
    degree: int


class GraphEdgeOut(Answer):
    source: str
    target: str


class NoteGraphOut(Answer):
    nodes: list[GraphNodeOut]
    edges: list[GraphEdgeOut]


class OutgoingLinkOut(Answer):
    title: str
    note_id: str | None
    heading: str | None
    alias: str | None


class BacklinkOut(Answer):
    note_id: str
    title: str
    snippets: list[str]


class MentionOut(Answer):
    note_id: str
    title: str
    count: int
    snippets: list[str]


class OutlineEntryOut(Answer):
    level: int
    text: str


class NoteConnectionsOut(Answer):
    outgoing: list[OutgoingLinkOut]
    backlinks: list[BacklinkOut]
    unlinked: list[MentionOut]
    outline: list[OutlineEntryOut]


class NotesImportedOut(Answer):
    created: list[str]
    updated: list[str]
    skipped: list[str]
    renamed: list[str]
    values: list[str]
    kept_local: list[str]
    conflicts: list[str]
    errors: list[str]
    places: list[str]
    attachments_skipped: int
    attachments_imported: int
    dry_run: bool


class NoteFileOut(Answer):
    name: str
    url: str
