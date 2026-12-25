# Next: the last update, then fixes only

Work on one item at a time. Test only what an item touches; one full run before the release. Read results, not whole logs.

## Start

- Start from commit `6230af26` (main plus the dialogue page; reviewed). The head of the working branch also holds the
  suggestions of the local model, which are parked: do not release them.
- Commits: author `jarvic <jarvic@localhost>`, no trailers. No force push. Never commit private data. No timed deletion.
- In every script and test server set `HOME` and `PPOS_LOCAL_DATA_DIR` to a scratch folder, and `PYTHONPATH` to this
  checkout's `packages` and `apps/api`.

## Fixed, not released: needs an independent look

Branch point `6230af26`, two commits; main is unchanged. To release: review the second, then follow "Release" with those
two commits only (the parked suggestions of the local model stay off main).

1. **Message missing.** Cause: in the test, the page still open during the setup could finish its own start-up check
   while the reload ran; it took the line and showed the message on the page that then went. Test only: the setup now
   happens with no page of the app open. 40 of 40 passed.
2. **Small window.** Commit `ae4d010`, `SmallWindow.tsx`. Cause: with an old "locked" answer, each arriving unlocked
   note was forgotten, which cancelled the running question about the lock: an endless loop. Now it forgets once per
   answer. This changes when locked text is dropped from memory, so it waits for the look. 40 of 40 passed;
   `small-window.spec.ts` and the lock specs (115) and `vitest` (2136) passed. Not run: `scripts/run_tests.py`, the
   other browser tests. No CHANGELOG entry yet.

Small and left as it is: a page reloaded in the very moment it finds a dialogue deleted can lose that message.

## Release

Full `scripts/run_tests.py -n 2`, `npx vitest run` and the browser tests; CHANGELOG; push to main when green. Tell the
owner in a few lines what is new, how to update (Settings, About, Updates) and what was not tested.

## Parked

- Suggestions of the local model for preparing: five open points at the end of `docs/specs/prepare-me.md`.
- Voice: small, easy fixes only (owner).
- Seen once and not again in 8 repeats: `note-lines.spec.ts:24` and `:43`, `scheduled-workflows.spec.ts:9`.
  `layouts.spec.ts:796` is off by one pixel now and then.
