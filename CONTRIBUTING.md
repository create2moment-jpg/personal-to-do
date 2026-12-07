# Contributing

## Setup

```bash
make setup          # venv + Python/Node dependencies + git hooks
make build          # build the web UI
make api            # http://127.0.0.1:8765
make web            # http://127.0.0.1:5173 with hot reload (proxies /api; no extra setting needed)
```

## Checks (all must pass)

```bash
make check          # ruff, mypy --strict, pytest, tsc, vitest, repo safety guard
make e2e            # Playwright against a throwaway demo workspace (build the UI first)
```

Python is formatted with `ruff format`; web code is not auto-formatted (long lines are normal).

## Conventions

- Hexagonal layout: `domain` (no I/O) → `application` (use cases, ports) → `infrastructure`
  (SQLite, files) and `apps/api` (HTTP). The UI is `apps/web`.
- Schema changes are numbered, reversible migrations in `migrations/` (`NNNN_name.up.sql`
  and `.down.sql`, contiguous). Never edit an applied migration.
- Small, logical commits with imperative messages. Never commit anything from `LOCAL_DATA_DIR`;
  the pre-commit hook and CI guard block databases, documents and secrets.
- No telemetry and no network calls except to a local model server you configure.
- Releases: bump `__version__` in `packages/ppos/__init__.py` (the single source; also
  `apps/web/package.json`, which a test keeps equal), update `CHANGELOG.md`, run
  `python scripts/third_party_notices.py`, and push a `v<version>` tag.
