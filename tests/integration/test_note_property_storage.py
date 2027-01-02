"""Migration 0056 and the repository: values travel with the note into the trash and back."""

from __future__ import annotations

from datetime import datetime, timezone

from ppos.domain.note_properties import Option, Property, PropertyType
from ppos.infrastructure import migrations
from ppos.infrastructure.config import DEFAULT_MIGRATIONS_DIR, Settings
from ppos.infrastructure.db import connect
from ppos.infrastructure.sqlite_repos import SqliteUnitOfWorkFactory

AT = datetime(2026, 1, 1, tzinfo=timezone.utc)


def test_the_migration_goes_down_and_up(settings: Settings) -> None:
    settings.db_path.parent.mkdir(parents=True)
    conn = connect(settings.db_path)
    try:
        migrations.prepare_database(conn, DEFAULT_MIGRATIONS_DIR, True)
        for _ in range(2):
            found = migrations.discover(DEFAULT_MIGRATIONS_DIR)
            since = sum(m.version >= 56 for m in found)  # 56 made the properties
            migrations.downgrade(conn, found, since)
            assert not conn.execute(
                "SELECT 1 FROM sqlite_master WHERE name LIKE 'note_propert%'"
            ).fetchone()
            migrations.prepare_database(conn, DEFAULT_MIGRATIONS_DIR, True)
    finally:
        conn.close()


def test_values_go_to_the_trash_and_come_back(settings: Settings) -> None:
    settings.db_path.parent.mkdir(parents=True)
    conn = connect(settings.db_path)
    try:
        migrations.prepare_database(conn, DEFAULT_MIGRATIONS_DIR, True)
        conn.execute(
            "INSERT INTO notes (id, title, created_at, updated_at) VALUES ('n', 't', ?, ?)",
            (AT.isoformat(), AT.isoformat()),
        )
    finally:
        conn.close()
    uow_factory = SqliteUnitOfWorkFactory(settings.db_path)
    with uow_factory() as uow:
        prop = Property("p", "Status", PropertyType.CHOICE, AT, AT, [Option("o", "Done")])
        uow.note_properties.save(prop)
        uow.note_properties.put("n", "p", "o")
        uow.note_properties.save(prop)  # saving a definition again keeps its values
        assert uow.note_properties.values("n") == {"p": "o"}
        uow.notes.trash("n", AT)
        assert uow.note_properties.values("n") == {}
        assert uow.note_properties.trashed() == [("n", {"p": "o"}, None)]
        assert uow.notes.untrash("n")
        assert uow.note_properties.values("n") == {"p": "o"}
        assert uow.note_properties.properties() == [prop]
