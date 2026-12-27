# Next: fixes only

Work on one item at a time. Test only what an item touches; one full run before the release. Read results, not whole logs.

## Released on 27 Dec

Main is `e3827d9`: `6230af26` + the two reviewed fixes + the CHANGELOG entry. The parked suggestions of the local model
are not on main.

Run on 27 Dec (a Sunday): `vitest` 2136 passed; Python 4086, one speed limit missed under load, passed 3 of 3 alone;
browser tests passed except the four below, which fail the same way on main `a85d361`.

## Test faults found on the way (not app faults seen; fix next)

- `vault-recovery.spec.ts:53`: without `PPOS_E2E_PORT` its server takes port 8799, which the main test server has.
  With `PPOS_E2E_PORT=8799` set: 3 passed.
- `layouts.spec.ts:403` and `:849`, `project-pages.spec.ts:372`: fail on a Sunday (no weekday meeting today; "in three
  days" is next week). With server and browser moved to Monday: 6 of 6 passed.

## Parked

- Suggestions of the local model for preparing: five open points at the end of `docs/specs/prepare-me.md`.
- Voice: small, easy fixes only (owner).
- Seen once and not again in 8 repeats: `note-lines.spec.ts:24` and `:43`, `scheduled-workflows.spec.ts:9`.
  `layouts.spec.ts:796` is off by one pixel now and then.
