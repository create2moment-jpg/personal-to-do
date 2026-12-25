# Next: the last update, then fixes only

Work on one item at a time. Test only what an item touches; one full run before the release. Read results, not whole logs.

## Start

- Start from commit `6230af26` (main plus the dialogue page; reviewed). The head of the working branch also holds the
  suggestions of the local model, which are parked: do not release them.
- Commits: author `jarvic <jarvic@localhost>`, no trailers. No force push. Never commit private data. No timed deletion.
- In every script and test server set `HOME` and `PPOS_LOCAL_DATA_DIR` to a scratch folder, and `PYTHONPATH` to this
  checkout's `packages` and `apps/api`.

## To fix

1. **Message missing.** `apps/web/e2e/dialogues.spec.ts:279`, fails about 2 of 20 at line 305: text typed for a dialogue that was
   deleted on another device is removed from the browser, but "Not saved: this dialogue is deleted" is not always shown.
   Cause not found yet.
2. **Small window.** `apps/web/e2e/small-window.spec.ts:296`, fails about 8 of 20 at line 322, also on main: after unlocking
   elsewhere the small window does not show the locked note again. The text is stored (line 321 passed every time).
   Cause not found yet.

For each: find the cause, fix it, repeat that test 40 times (`--repeat-each=40`, `--trace off`). Do not loosen the test to
get it green. A fix that changes how text is saved, locked or deleted needs an independent look before the release.

## Release

Full `scripts/run_tests.py -n 2`, `npx vitest run` and the browser tests; CHANGELOG; push to main when green. Tell the
owner in a few lines what is new, how to update (Settings, About, Updates) and what was not tested.

## Parked

- Suggestions of the local model for preparing: five open points at the end of `docs/specs/prepare-me.md`.
- Voice: small, easy fixes only (owner).
- Seen once and not again in 8 repeats: `note-lines.spec.ts:24` and `:43`, `scheduled-workflows.spec.ts:9`.
  `layouts.spec.ts:796` is off by one pixel now and then.
