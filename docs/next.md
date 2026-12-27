# Next: the last update, then fixes only

Work on one item at a time. Test only what an item touches; one full run before the release. Read results, not whole logs.

## Start

- Start from commit `6230af26` (main plus the dialogue page; reviewed). The head of the working branch also holds the
  suggestions of the local model, which are parked: do not release them.
- Commits: author `jarvic <jarvic@localhost>`, no trailers. No force push. Never commit private data. No timed deletion.
- In every script and test server set `HOME` and `PPOS_LOCAL_DATA_DIR` to a scratch folder, and `PYTHONPATH` to this
  checkout's `packages` and `apps/api`.

## Tested, waiting for the push to main

Local release branch: `6230af26` + `13f1eb4b`, `ae4d010e` (reviewed, no findings) + the CHANGELOG commit `e3827d9` (all
merged here too). The push of that branch to main was not permitted in the session; it needs the owner's go-ahead.
The parked suggestions of the local model stay off main.

Run on 27 Dec (a Sunday): `vitest` 2136 passed; Python 4086, one speed limit missed under load, passed 3 of 3 alone;
browser tests passed except the four below, which fail the same way on main `a85d361`.

## Test faults found on the way (not app faults seen; fix next)

- `vault-recovery.spec.ts:53`: without `PPOS_E2E_PORT` its server takes port 8799, which the main test server has.
  With `PPOS_E2E_PORT=8799` set: 3 passed.
- `layouts.spec.ts:403` and `:849`, `project-pages.spec.ts:372`: fail on a Sunday (no weekday meeting today; "in three
  days" is next week). With server and browser moved to Monday: 6 of 6 passed.

## Release

Full `scripts/run_tests.py -n 2`, `npx vitest run` and the browser tests; CHANGELOG; push to main when green. Tell the
owner in a few lines what is new, how to update (Settings, About, Updates) and what was not tested.

## Parked

- Suggestions of the local model for preparing: five open points at the end of `docs/specs/prepare-me.md`.
- Voice: small, easy fixes only (owner).
- Seen once and not again in 8 repeats: `note-lines.spec.ts:24` and `:43`, `scheduled-workflows.spec.ts:9`.
  `layouts.spec.ts:796` is off by one pixel now and then.
