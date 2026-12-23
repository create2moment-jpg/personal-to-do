# Vault for passwords and keys

Status: core, API and the page "Vault" (G Y) built and reviewed (2026-12-22). The Git sync (sections 7 and 15) is built with its screen; its server side was reviewed, the findings are fixed. The way back in (section 14): core and API built.
Backlog: B-076 (this, with the recovery sheet), B-077 (Git sync), B-101 (way back in), B-078 (one-time codes, import). In code it is called
`secrets_vault`; `Container.vault` is the Markdown vault and is something else.

"**Built**" marks what the core does today. Everything else is a requirement for the next steps.

## 1. What it protects against, and what not

| Situation | Protected? |
|---|---|
| Laptop lost or stolen, computer off or vault locked | Yes **with the generated words**. With an invented passphrase only as far as nobody guesses it: the thief can try without limit |
| The vault file or a backup leaks | The same, **for every old version too**, with the passphrase each one had. Changing the passphrase later does not protect copies that already leaked |
| The Git remote (B-077) | Treat it as leaked from the first day: the host, and anyone who ever gets access, can keep every version and guess for years. Only the generated words are good enough for sync |
| Someone reads the app database, search, exports, logs, audit log or AI prompts | Yes: the vault is in none of them. The only link is the encrypted file in backups |
| Another ordinary user of the computer | Yes: file mode 0600, folder 0700, and the browser must be paired |
| An administrator (root) of the computer | **No.** Root can read memory, record keys and change the app. On a managed office computer that includes the IT department |
| A web page on another site or port | Yes: Origin check, SameSite cookie, bind secret, vault session (section 7) |
| Script injected into our own pages (a flaw in how the app shows a note, board or file) | **No, while a window has the vault open**: it could call the vault like the page does. Reduced by the content security policy, by showing vault text as plain text only, and by asking for one value at a time. A locked vault stays closed |
| The API token in `config/api_token` | It lies in a file any program of the owner can read, so the vault does not accept it at all |
| Development and proxy settings (`PPOS_DEV`, `PPOS_CORS_ORIGINS`, `PPOS_AUTH=false`, `PPOS_REQUIRE_PAIRING=false`, a network address) | They weaken the checks above, so the vault is switched off with any of them. A reverse proxy on this computer that keeps a local host name cannot be detected: do not put one in front of the vault. Known proxy and tunnel headers are refused |
| An SSH port forward (`ssh -L`) to this computer | **Allowed, and it cannot be detected**: to the app it looks like a local browser. The other computer still needs a pairing link and the passphrase, and SSH encrypts the way. But then the values are shown, copied and maybe remembered **there** |
| The browser's own password manager | **Partly.** It may offer to save the passphrase or an entry, and then holds a copy, maybe in a cloud account. Fields are marked so that it should not; browsers may ignore that. The user is told to answer "never" |
| Someone changes the file | Detected: age authenticates every byte. Putting a **complete older copy** in place is noticed only while the vault is open; after a start it cannot be |
| Someone looks at the screen | Partly: values are hidden until asked for. Titles, user names and web addresses are visible while open |
| Someone uses the computer while the vault is open | **No**, until the idle lock. Changing the passphrase does need the current one |
| Malware running as the owner | **No.** It can record the passphrase when it is typed. Reading the server's memory is made harder on Linux (section 6), not impossible |
| A browser extension with access to pages | **No.** Use a browser profile without extensions |
| Core dumps of our own processes | Yes: switched off for the server and the helper before a passphrase is used |
| Swap and hibernation | **No**, unless the disk is encrypted: the server's memory and the helper's large work area can be written there. Full-disk encryption is recommended |
| Forgotten passphrase | **No recovery exists**, unless the way back in was set up before (section 14) |
| Someone has the owner's mailbox **and** the vault folder (or a backup) | **No, if the way back in is on and the answers can be guessed.** The code from the mail and the answers together open the vault. Each guess costs as much as a guess at a new passphrase, but they can be tried as fast as the other person's computers allow, and answers that family, friends or the internet know protect nothing. The mailbox alone, the folder alone, or the code without the answers open nothing |

What an observer of the encrypted file learns: its size (rounded up to 4 KiB), when it was saved, how often, and the
cost setting. Not the number of entries, titles or addresses.

## 2. The file

- **Where:** `<data folder>/vault/vault.age`. Mode 0600 in a 0700 folder; looser rights are repaired when it
  is read. A symbolic link in place of the folder, `versions/` or the file is refused with a message, and a backup then fails
  loudly instead of leaving the passwords out.
- **Outer format:** age v1, binary, passphrase (`scrypt`) recipient. Opens with the public tool:
  `age -d vault.age`. Before any work the header is checked: exactly one `scrypt` recipient, and a cost at most two steps
  above the highest this install ever wrote or opened (`config/vault_cost`, not in backups), never above 2^22. A new computer starts with the limit 2^22.
  A file above the limit may still be genuine, from a faster computer: the answer says how much memory it needs, and "open anyway" opens it, up to 2^22.
  Anything else (plain text, an age file for a public key) is refused. B-077 must use this same check before a commit.
- **Inner format:** UTF-8 JSON padded with spaces to a multiple of 4 KiB:

```
format "ppos-vault", version 1, vault_id, revision, saves [ids of the last 200 saves],
created_at, changed_at, idle_minutes,
entries [ id, kind (login | key | note), revision, created_at, updated_at, deleted_at,
          content { title, username, secret, url, notes, fields [ id, name, value, hidden ] },
          history [ revision, replaced_at, content ] ]
```

- `version` 2 (only while the way back in is on) has one more part, `recovery`: id, mail address, public half, and which recovery file and which of its two locked passphrases belong to it.
- **Strict reading:** a higher `version` or an unknown field is refused and the file is left alone, so an older app can
  never drop data a newer one wrote. Every format change raises `version`. Migration happens in memory at unlock; the new
  form is written at the next save, and the file as it was stays in the previous versions.
- **History:** a change keeps the whole previous content of the entry. Deleting moves an entry to "Recently deleted".
  Nothing is removed by age or count, only by "Delete forever", which asks first. "Delete forever" does **not** reach
  previous versions, backups or Git.
- Ids of entries and fields: 1 to 64 of `A-Z a-z 0-9 _ -`, checked on writing and reading. Errors never repeat an id.
- Limits: 65,536 characters per value (characters, not bytes) (1,000 characters for title, user name and field name), 100 custom fields, 16 MiB in total.
  A change over a limit is refused with a clear message; reading never enforces them.

### Library: `pyrage` 1.4.0

| Check | Result (2026-12-22) |
|---|---|
| Licence | MIT; it wraps the Rust `age` crate (MIT or Apache-2.0) |
| Wheels | manylinux2014 x86_64 and aarch64, `abi3` for Python 3.10 and later; also macOS and Windows. About 0.9 MB |
| Maintenance | 1.0 in 2022, 1.3 in June 2025, 1.4.0 in August 2026. One main maintainer: the fallback is that the file format is public and has other implementations |
| Bundled Rust libraries | All permissive, by the component list in the wheel |
| Known vulnerabilities | None found that touches the passphrase functions. Two bundled libraries are in the range of an advisory for other functions: `pyo3` 0.24.2 (RUSTSEC-2026-0176) and `curve25519-dalek` 4.1.1 (RUSTSEC-2024-0344). So **only** `pyrage.passphrase` may be used, never recipients, identities or plugins; a test holds this. Looking again: B-096 |

It fits, with three properties that shaped the design:

1. **It holds Python's global lock while it works** (measured: every other thread stops for 1.2 s). It also needs 0.5 to 1 GB
   for that time (highest measured: 1,038 MB). So it runs in a **short-lived child process**: the app keeps answering, and running out of memory ends the
   child, not the server.
2. **The cost cannot be chosen.** It aims at one second, from one very short measurement, so a busy moment can produce a
   much weaker file. The app reads the cost from the header and tries again (section 4).
3. **It refuses files 16 times more costly than its own measurement.** A busy moment can refuse a good file, so this error is
   retried and never reported as a wrong passphrase.

## 3. Saving

**Built.** In this order, under a lock file (`flock`) that also covers a second running copy of the app:

1. Compare the file on disk with the one that was opened (SHA-256). If it changed, see section 5.
2. If the bytes on disk are not among the previous versions yet (a restored file), copy them there.
3. Encrypt, and **open the result again and compare it**, every time.
4. Write it to `vault/versions/vault-<number>-<time>-<sha256>.age` (temporary file, `fsync`, rename, `fsync` of the folder).
5. The same for `vault.age`.

A crash at any point leaves a complete old file or a complete new one. After a crash between 4 and 5 the change the user was
never told about is still in the versions. Every state ever saved is there, including the current one, so replacing `vault.age`
from outside cannot lose anything. Versions are never removed automatically. The number gives the order even when the clock was wrong; the
checksum shows a damaged version without the passphrase. A version that cannot be read is listed as such and stops nothing.

**How long it takes:** 2 to 6 seconds normally. On a very busy computer **a save can take a minute or more**. One try may take 120 seconds;
a try that runs out of time is lost, not the save: the next one follows, or a result already in hand is used if it is strong enough. After two lost
tries the save is refused with "took too long", nothing is changed, and the window keeps what was typed.

**Damaged file:** nothing is written, and the vault stays closed with "this file is damaged". Damage in the first lines looks the same as
a wrong passphrase, so that message mentions both when the file matches no known version. The way back is
**Open a previous version**: the damaged file is copied to the versions first. A missing `vault.age` with versions present
is never answered by creating an empty vault: the state is then `versions_only`.

## 4. Passphrase

- **Proposed: six random words** from the EFF long list (7,772 words after leaving out those with a hyphen): 77 bits. Made with
  `secrets`.
- **Own passphrase:** at least 16 characters, at least 8 different ones, no line breaks or control characters, no space at the
  start or end. A small list refuses what people type first: one piece repeated, rows of keys, alphabets and numbers in order, years,
  "password" and its like, when little else is left. This is a floor, not a measure of strength: a quotation passes it.
  **The screen offers the generated words first**; an own passphrase is the second choice, with the reason.
- Unicode is normalised (NFC), so the same letters typed on another keyboard work.
- **Cost:** scrypt with r=8, p=1 and N usually 2^19 or 2^20 (today's note lock: 2^15). Every save tries up to five times for at least
  2^18 (256 MB for every guess). **A new vault or a new passphrase needs it**; if the computer is too busy, nothing is changed and the user is asked to try again.
  An ordinary save takes the best of the five, never below 2^15: refusing would lose what was typed. `status` then says `weak`, and the next save tries
  for full strength again. Six random words are far out of reach either way.
- **Wrong attempts:** five free, then a wait of 2, 4, 8 … up to 300 seconds, for everyone, also for the correct passphrase.
  One attempt at a time, so many requests cannot use up the memory. The count and the end of the wait survive a restart (`config/vault_attempts`: two
  numbers, not in backups). A missing or damaged file counts as none, and a clock set back never makes the wait longer than it would normally be. This slows guessing
  through the app only; it does nothing against someone who has the file.
- **Changing it** needs the current one and counts as an attempt. Previous versions, backups and Git still open with the old passphrase.
  If it was exposed: change the passwords **inside** the vault as well.
  Once the new file is written this is never reported as a failure: the answer is "changed", or "changed, now locked" when "Lock now" came in between.
- **The new passphrase is forgotten, an older one is known: built.** An older version does not open with the old passphrase alone, because that would let
  anybody with an old passphrase put an old state in place (section 7, rule 14). The way out needs a terminal on this computer:
  `ppos vault set-aside` asks, moves the current file into the versions and deletes nothing. Then `status` says `versions_only`, and any version opens with its own passphrase.
  The refusal, and the answer from the third wrong try on, name this command.

## 5. Two windows, two copies

- Each entry has a revision. A change names the revision it is based on; if that is old, nothing is written and the answer is
  409 with the current revision. The window keeps what was typed and shows both.
- Changes are applied to the latest state, one at a time, so edits to different entries never collide.
- An entry gets its id from the window that creates it. Repeating the same create or the same change after a lost
  answer succeeds and changes nothing.
- An edit sends only what changed. Hidden values the window never received are "keep", never blank.
- **File changed outside:** it is read again. If this session's last save is among its `saves`, it is a successor and the change is applied
  on top. If not (an older backup, another branch), the vault locks and says so; nothing is overwritten and the
  newer state is in the versions. If the passphrase does not fit, it locks as well.
- **Unlocking while it is open** (a second window) only checks the passphrase when the file is the same: what is in memory stays. A different
  file is treated exactly as above.

## 6. Keys in memory, and the limits

While unlocked the server holds the passphrase and the decrypted entries. Each save needs the passphrase, because an age
passphrase file has no other key.

- **Built:** no secret in any `repr`, error or log; the vault code logs only the kind of an unexpected error. The child gets the passphrase through a
  pipe (never arguments, environment or a file) and ends after one operation, at most 60 seconds per try.
- **Built:** before a passphrase is used, the server and the child switch off core dumps and set `PR_SET_DUMPABLE` to 0, so other programs of the same user
  cannot attach to them or read their memory through `/proc` (root still can). When memory runs out, Linux ends the child first (`oom_score_adj` 1000).
- Python cannot promise to erase text. The held passphrase is overwritten on lock; the copy from the request, the decoded
  entries and copies made by the interpreter stay until their memory is reused.
- The browser is the same: an answer that was shown may stay in its memory. Values are kept in component state only, dropped on
  hide, lock and leaving the page. Never in the query cache, `localStorage`, `sessionStorage`, IndexedDB, the URL or the service worker cache.

## 7. API

**Built** (`apps/api/ppos_api/routes/secrets_vault.py`), prefix `/api/secrets-vault`. Ids, version names and values travel in bodies only.

| Call | Sends to the browser |
|---|---|
| `GET /status` | state (`none`, `locked`, `unlocked`, `versions_only`), `weak`, whether **this** window unlocked it and, only then, seconds left, idle minutes and revision. The versions when the file is missing or was not saved here |
| `POST /create`, `/unlock`, `/passphrase` | status and the session token of this window (null: done, but locked in the meantime). `/create` with `suggest` only proposes random words; also with a vault there, when a way back in is set up (section 14: the new passphrase). `/unlock` with `version` opens a previous version and makes it the current file; `open_anyway` after `VaultCostlyError` |
| `POST /lock`, `/idle` | status |
| `GET /entries`, `/entries/deleted` | id, kind, title, user name, web address, dates, revision, whether a secret and a note exist |
| `POST /entries/read` | the same, custom fields (value null when hidden) and for each old revision its date and **what** was replaced (`secret`, `title`, `field:<id>` with the name of the field), never the value |
| `POST /entries/reveal` | **one** value: `secret`, `notes`, `title`, `username`, `url` or `field:<id>`, current or of an old revision |
| `POST /entries/create`, `/update`, `/delete`, `/restore` | the entry as in `read` |
| `POST /entries/delete-forever` | only that it is done |
| `POST /generate` | one generated value and its bits |
| `GET /versions` | name, number, time, size, intact, readable, current; the total size; where the vault file is (for the recovery sheet) |

### Binding rules, each with a test in `tests/api/test_secrets_vault_api.py`

1. **403 for every route** with the API token, a signed URL, `PPOS_AUTH=false`, `PPOS_REQUIRE_PAIRING=false`, a bind that is not
   loopback, `PPOS_DEV` or `PPOS_CORS_ORIGINS`. Also for a host name or a caller that is not this computer, for a request with proxy headers, and for one with
   anything after a `?` in the address.
2. **Vault session.** All but `status`, `create`, `unlock`, `lock`, `recovery/questions` and `recovery/reset` need the header `X-PPOS-Vault`: 256 random bits for each window. The server
   keeps only hashes in memory and compares all of them in constant time. Missing or wrong: 423. It is tied to the paired browser and does not work
   in another one. It is checked when a request arrives **and again at the moment the data is read or a save starts**, so a request from before
   "Lock now" ends there, even when another window has unlocked since. Locking needs no session: every window of a paired browser can lock. It ends with lock, idle time, suspend, restart and
   a restore; a new passphrase ends it for the other windows.
3. **A change without this page's `Origin` is refused** (403), also when the header is missing.
4. **Nothing that was sent comes back** in an error, a header or the log at any level: no validation details, no exception text, no traceback.
5. **`Cache-Control: no-store` on every answer**, refusals and failures too.
6. **No id, version name or value in a URL.** An address that is not one of the calls above is written to the logs as `/api/secrets-vault/***`.
7. **Lists and entries never hold a secret, a note text or a hidden value**, also not from history.
8. **`status` does not extend the idle time.**
9. **Audit log:** exactly the words "unlocked", "locked" (also when the time was up), "changed" and "recovered" (the passphrase was replaced with the recovery code), without id, title or count. A wrong passphrase is not
   recorded. If the database is busy, the entry is missing; the vault call still succeeds.
10. **Slow calls run off the event loop.** A second slow call at the same time gets 429 `VaultBusyError` at once and is never queued; the screen
    repeats it. Too many wrong passphrases is 429 `TooManyAttemptsError`. Both have `Retry-After` and `retry_after` in seconds.
11. **Limits:** a passphrase at most 1,024 characters, a request at most 16 MiB, whatever its stated length.
12. **409 carries the current revision.** Repeating a create or change after a lost answer changes nothing. (For `/create` of the vault: 409, then
    unlock. For `/passphrase`: "wrong passphrase", then unlock with the new one.)
13. **`vault.age` missing, versions present:** `status` says `versions_only`, `create` gets 409.
14. **An old passphrase alone cannot put an old state in place:** while the current file is one of ours, `/unlock` with `version` needs an open window. Else 423 `VaultNeedsCurrentError`, which names the way out (section 4).
15. **Each workspace has its own vault, session and waiting time** (ADR-0007): they live in its container, nothing in a module.
16. **After a full session** the database, search, export, backup, audit log and server log contain no trace of an entry or passphrase. No other module
    of the app refers to the vault, so search, assistant, command menu, Markdown export and diagnostics cannot reach it.

### Binding for the screens (built; tests: `apps/web/e2e/vault-page.spec.ts`, `vault-whole-way.spec.ts`, `src/lib/vault.test.ts`)

All data of the vault in the browser is in `apps/web/src/lib/vault.ts`: one object in memory, apart from the query cache every other page uses.

Keeping secrets:

- Values never in `localStorage`, `sessionStorage`, IndexedDB, the query cache, the URL, the page title or the service worker cache. The session token
  is kept in memory only.
- A lock in one window, or a 423, blanks every window at once.
- **No request in the background but `/status`.** Anything else would extend the idle time without a person there.
- Entries are plain text: no Markdown, no HTML, no automatic links or previews. A web address opens only on a click, only `http` and `https`, without a referrer.
- One value is shown at a time, hidden again on lock and on leaving. Copy works without showing it. The clipboard rules are section 8.
- Passphrase and value fields are marked so that password managers and spell checkers leave them alone.

Passphrase:

- The generated words are offered first. **An own passphrase is a separate step** with the reason against it.
- **Bits are shown only for generated values**, never as a rating of something typed: nobody can measure that.
- The five statements of section 11 are shown at creation; "If you forget it, everything is lost" is a box to tick.
- A new own passphrase is asked for twice. After a change the screen says **which passphrase is valid now**, also for "changed, now locked", and that older
  versions and backups still open with the old one.
- After too many wrong tries it counts down `retry_after` and keeps the button off until then.
- Forgotten new passphrase, in plain words: "Do you only know the passphrase from before the change? Then an older version can be opened: …" with the command.
- `VaultCostlyError`, in plain words: "This file was made on a much faster computer, or somebody made it to block yours. Opening needs about N MB. Open it anyway?"

Saving:

- A long save shows "Saving…" and **blocks nothing else**: reading, copying, searching and "Lock now" keep working.
- A failed save keeps what was typed, says so, and offers to try again. After a 409 both versions are shown.
- **What was typed and not saved survives a lock and the next unlock** in that window: in memory only, not visible while locked, and gone when the window is closed.
- `weak`: "saved with less protection than usual; the next save tries again". `VaultBusyError`: wait and repeat, not an error message.
- **A screen of its own for `versions_only`**: says that nothing is lost, lists the versions with date and size, and asks for the passphrase each was saved with.
  It never offers to create a new vault.

Decided while building:

- **On this page letters search**, so the "G" and "C" shortcuts of the app do not work there; Ctrl+K, `?` and `[` do. The password is copied with
  Ctrl+C when nothing is marked, the user name with Ctrl+B. Alt+N adds an entry, Alt+L locks.
- **Fields for secrets are text fields drawn as dots**, not `type="password"`: the browser would offer to keep the value in its own password store.
- **When another window saved**, the list is read again at the next key or click, because a read by itself would count as use.
- **What was typed stays in reach.** An entry that is gone (deleted in another window) stays in the list as "Not saved" while something typed for it is not saved. When it was
  deleted for good, saving offers it as a new entry. After a conflict the fields are merged one by one: a field only the other window added stays.
- **After a gap of more than 3 seconds** (the computer slept) a shown value goes first, then `status` is asked. Notes only fetched for editing are dropped at a lock.
- **"Do not clear"** beside "Clear now": the page cannot see what another program put on the clipboard. When another program was in front since the copy, the page says that it was cleared.
- **Copying a user name or an address** replaces the password on the clipboard, so the countdown ends. The same for anything else copied in the page.
- **Going to another site or closing the window** with something typed and not saved: the browser asks first. Then it is gone.
- **The command menu** can open the page, start an entry and lock. It never sees an entry.

### The sync's calls (B-077)

**Built.** The same gate and rules as above. `status` carries `sync` for every window, so the screen needs no second request in the background:

`sync: {state, reason, message, kind, public, last_ok, both_changed, notice}`

| Field | Meaning |
|---|---|
| `state` | `off`, `paused`, `running`, `synced`, `pending` (saved here, sent within about 20 s), `waiting` (goes on after a step, or by itself), `problem` |
| `reason`, `message` | For `waiting` and `problem`: a word for the code and a sentence to show as it is |
| `kind` | `ssh`, `https`, `folder`. The address itself is never sent back |
| `public` | true: anybody can read the repository without signing in (show it as a warning); null: cannot be known |
| `last_ok` | When both places last had the same |
| `both_changed` | Ids of entries where the last merge kept two versions of a value; only for a window that has the vault open, and gone after a restart |
| `notice` | A sentence to show until the owner has seen it, or null: one of the two copies was an older one, so nothing was deleted by the merge; or the recovery code of this computer does not count any more, and where its file is |

`waiting`: `unlock`, `passphrase`, `weak_passphrase`, `not_checked`, `weak_file`, `offline`, `timeout`, `busy`.
`problem`: `no_access`, `host_key`, `not_found`, `refused`, `other_content`, `other_vault`, `damaged`, `costly`, `unreadable`, `too_large`, `no_file`,
`set_up`, `no_git`, `failed`.

| Call | Body | Answer |
|---|---|---|
| `POST /sync/test` | `address` | `found` (`empty`, `vault`), `same` (it is the file that is here), `kind`, `public`, `passphrase` (`strong`, `own`, `weak`), `own_warning` (only for `own`: show it with a box of its own), `warnings` (sentences to show). Changes nothing. Can take a minute |
| `POST /sync/connect` | `address`, `understood: true`, `own_passphrase_ok` | status. 422: not confirmed, or the passphrase is too weak (change it first). 422 `OwnPassphraseError`: made up by a person: ask separately, then repeat with `own_passphrase_ok: true`. 409: set up already. The first run starts in the background: follow `status` |
| `POST /sync/now` | none | status; runs in the background. 409: off or paused |
| `POST /sync/seen` | none | status, without `notice` and `both_changed` |
| `POST /sync/pause` | `paused` | status |
| `POST /sync/disconnect` | none | status. Deletes nothing |
| `POST /sync/open-theirs` | `passphrase`, `open_anyway` | For `waiting: passphrase` and `problem: costly`. status and `session`: **replace the token of the window with it**. When the vault has the other passphrase from now on, the other windows have to unlock again |
| `POST /sync/start-from` | `address`, `passphrase`, `understood: true`, `open_anyway` | A computer without a vault takes over the one in the repository; needs no vault session. status and `session`, as `/unlock`. 409: there is a vault here already, or none there |
| `POST /check-sheet` | `passphrase` | `{opens: true}`, or 422 as for a wrong passphrase (it counts as an attempt) |

A connection that fails in `test`, `connect` or `start-from` is 502 `VaultSyncError` with `reason` and `detail`. An address that cannot be used is 422 `VaultSyncAddressError`.
A second sync call at the same time is 429 `VaultBusyError`. While the state is `running`, ask `status` every second or two. After a merge the
`revision` in `status` changes: read the lists again.

For the screen: show the four `warnings` before `connect` and `start-from` with a box to tick; for `both_changed` say "changed on two computers: both values are kept"
and link to the entries; after `passphrase` ask for "the passphrase used on the other computer".

**The screen** (`VaultSync.tsx`, `VaultStartFrom.tsx`, `lib/vaultSync.ts`). Address, "Test the connection", warnings with the box, then on. The address stays in
the form and is gone with it. A problem with the login comes with steps and commands to copy; the app never runs them. The test only reads: whether the login may
write shows with the first send. `/status` is asked every 1.5 s while it runs. Outside the settings, a line at the top appears only for what does not go on
without the owner (a problem, another passphrase, a weak passphrase, both changed, a `notice`); "I have looked at it" calls `/sync/seen`. A passphrase the owner
made up gets its own warning and its own box, when the sync is switched on and when the passphrase is changed while it is on.

### Binding for the Git sync, each with a test in `tests/integration/test_vault_sync.py` or `tests/api/test_vault_sync_api.py`

**Built.** How it works is in section 15.

1. Off until the user sets it up; the vault works fully without Git, and a save never waits for the sync.
2. **Once sync is on, the passphrase must be strong enough to be guessed at for years:** at least six generated words, or a random password with 95 bits or more
   (20 characters of the generator, also with small letters and digits only). An own passphrase of at least 30 characters passes **only with a separate yes**: Git keeps every
   version for ever, and famous lines are guessed first; no program can tell a quotation from an invention. Setup refuses a weaker one before the first commit, and so does a change of the passphrase
   later. A file whose passphrase was never looked at, or is weak (an older version that was opened again), is not sent.
3. The set-up answers carry the warnings: the remote keeps every version for ever; **changing the passphrase later does not protect what the remote already has**;
   the times of the commits show when each save was made.
4. **Only `vault.age` and a short `README.md`**, in a repository of its own with one branch. Anything else stops the sync, at setup also when it is only in the
   history. This app's own repository and its data folder are refused.
5. Before a commit: the header is one age passphrase recipient and the cost is between 2^18 and 2^22. A weaker file waits for the next save.
6. **A pulled file gets the header and cost check first, then is copied to `versions/`, before anything else happens with it.** It is used only while the vault is open,
   only when it opens and belongs to the same vault. An older state put there is not taken over. **A sync never takes an entry away unless the other copy goes on from the last common state,
   and never brings an older passphrase back**, also not with "open theirs".
7. **When both changed, nothing is lost** (section 15).
8. **Never a force push, never a rewritten history.**
9. Git runs with a fixed list of arguments, no shell, a cleaned environment, time limits and no questions; hooks, filters and external helpers of the repository are off.
   For a folder the serving side runs here too, so it gets the same: no hooks, no commands from the settings of that repository.
10. **The address of the remote and its credentials never appear in a log, an error, an answer or the audit log.** An address with a name and password in it is refused.
11. The commit message and author hold no titles, counts or private name ("Update", "Vault", time zone UTC).
12. **"Check my sheet"** asks for the passphrase as written on the recovery sheet and confirms that it opens the file.

## 8. Clipboard on Linux

- Copy, then clear after 30 seconds with a visible countdown.
- A page may write to the clipboard only while it has the focus, and usually may not read it. So clearing can fail when
  another window is in front, and it cannot know whether something else was copied since. The page clears when it gets the focus
  back and says "The password may still be on the clipboard" until it did.
- **Clipboard managers** (Klipper, CopyQ, GNOME extensions) keep a history. A web page cannot prevent that. The user is told once.

## 9. Idle lock

- **Built:** 5 minutes by default (1, 5, 10, 15, 30, 60). Only real use counts, never status checks. A timer drops the
  data; it does not wait for the next request. Suspending the computer locks the vault, whatever time is left.
- Every window: count down from `status`, blank the values at once when it ends or when any window locks (`BroadcastChannel`, plus
  the 423 answer), and keep unsaved input in memory until unlocked again.
- "Lock now" is always visible. It works at once, also during a save (the save finishes).

## 10. Backup and restore

- **Built:** `vault/` with all versions is part of every backup, encrypted as it is. The archive takes a copy first, so a save during a
  backup cannot spoil its checksum. An unencrypted app backup still holds only the encrypted vault.
- **Built: restoring an app backup never takes passwords back.** The live vault stays the current one; the vault file and versions of
  the backup join its previous versions, from where they can be opened. Without a live vault (a new computer) the vault of the backup is
  used. The same for `ppos restore` and "Put back". When the live vault has versions but no current file (set aside), it stays that way and the
  backup's file joins the versions. A version that cannot be read does not stop a restore; it stays in the folder the restore moved aside.
- After a restore the vault is locked (**built**).
- Works fully without Git. The set-up of the sync (section 15) is this computer's: no backup carries it, and a restore leaves it as it is.

## 11. What the user is told, plainly

At creation; the first one has a box to tick:

1. **If you forget this passphrase, everything in the vault is lost. Nobody can recover it, and there is no reset**, unless you set up the way back in (section 14) before.
2. Write it on the recovery sheet and keep the paper somewhere safe, not with the laptop.
3. While the vault is open, anyone at this computer and any malicious program can read it.
4. Old copies open with the old passphrase, also after you change it. So choose a strong one now.
5. This vault has not been audited like established password managers. Bank and main e-mail logins are better kept there.

**Recovery sheet** (built): one printed page with the name of the file and where it is, how to open it without this app
(`age -d vault.age`), and **an empty line to write the passphrase by hand**. The app does not print the passphrase: it would pass through
the print queue and maybe a PDF. It is offered after setup and in the vault's settings. There, "Check my sheet" asks for the passphrase and
confirms it opens the file.

## 12. Generator

**Built.** Uses `secrets` only. Random: 8 to 128 characters (default 20) from chosen groups, at least one of each group, optionally without
look-alikes (`0 O o 1 l I |`). Words: 4 to 12 (default 6). Reports the bits. Every allowed result is equally likely.

## 13. Decisions (2026-12-22)

| # | Decision | Reason |
|---|---|---|
| 1 | One passphrase file, not a key file plus a data file | One file cannot get out of step with another and opens with one command. Price: about 2 to 6 s per save (in the background) and the passphrase in memory while open |
| 2 | A vault session per window | Another paired browser cannot read an open vault. Price: unlocking in each window |
| 3 | A restore keeps the live vault | Going back to last week's tasks must not take back this week's passwords |
| 4 | All versions are kept; their total size is shown; clean-up only on request | Nothing is deleted by itself |
| 5 | No clipboard clearing by the server (`wl-copy`, `xclip`) in the first version | More programs would see the secret |
| 6 | The passphrase is not printed on the recovery sheet | It is written by hand |
| 7 | Full strength for a new passphrase, best effort for a save | Section 4 |
| 8 | No maximum open time; suspending locks | The idle lock covers the rest. Locking together with the screen (D-Bus) can follow |

## 14. The way back in: a code by mail and three answers

**Built** (core, API and screens, 2026-12-22). Optional, **off until the owner sets it up**. It replaces a forgotten passphrase by a new one. In code: `vault_recovery`.

### How it works

- The app makes a random **recovery code**: 130 random bits and 20 bits of checksum, as six groups of five characters
  (`7K2QD-…`, digits and capital letters without I, L, O and U). Typing it is forgiving: small letters, spaces, missing dashes, O for 0, I or L for 1.
- The owner writes **three questions and answers of their own**. Of an answer only letters and digits count: no difference between capitals, accents,
  spaces and punctuation.
- **The app sends no mail and contacts nobody.** The API returns the code once; the page opens the owner's own mail program with it.
- A recovery key pair (X25519) is made. Its **private half is locked with the code and all three answers together**, as an age file at the full cost of a new
  passphrase (at least 2^18, never less). Neither the code nor the answers alone open anything, and nothing tells which part was wrong.
- Its **public half is kept inside the encrypted vault only**. At every change of the passphrase it locks the new passphrase, without asking for the code or answers.
  Because it is never read from the file outside, nobody can swap it to be handed the next passphrase.
- **It counts only after the code was typed back once.** Until then nothing on the disk changes, and an earlier code stays valid.

### The file `vault/vault_recovery.json`

Mode 0600, written atomically like the vault: the id, the date, the three questions, the hint of the address (`j…@g…`), the locked private half, and the
locked passphrase: the current one and the one before. The second makes a crash, or a backup taken during a change, harmless: one of the two always fits.

- **The questions and the hint can be read without any passphrase**, by whoever has the folder or a backup, and by a paired browser: they must be shown to
  somebody who is locked out. The page says so when they are written. The full mail address and the public half are only inside the vault.
- Part of every backup. **Never part of the Git sync**, which commits `vault.age` only.
- The vault remembers which recovery file belongs to it. The vault file gets `version` 2 while the way back in is on, and stays 1 without it.

### Refused at setup

Fewer or more than three questions, equal questions; an answer with fewer than four letters or digits, or of digits only with fewer than eight; an answer that is contained in one of the
questions, in another answer or in the mail address; an address that is none. The message says which answer, never what it was.

### API (prefix `/api/secrets-vault`)

"Window" means: needs `X-PPOS-Vault` like the other calls. All rules of section 7 apply.

| Call | Window | Body | Answer |
|---|---|---|---|
| `GET /status` | no | | as before, and `recovery`: true when this computer has a recovery file, so "Forgot the passphrase?" can be offered |
| `GET /recovery/questions` | no | | `available`, `questions` (three texts, or none), `email_hint`, `made_at`, `from_elsewhere`. The last is true when the current vault file was not saved on this computer: if its passphrase was changed elsewhere, the code cannot open it |
| `GET /recovery` | yes | | `state`, `email`, `email_hint`, `made_at`, `questions`, `waiting` (true: a new code waits to be typed back) |
| `POST /recovery/begin` | yes | `passphrase` (the current one), `email`, `questions`: three of `{question, answer}` | the same as `GET /recovery`, and `code`: **shown once**. Slow (4 to 10 s). Also for a renewal: the old code stays valid until the new one is confirmed. Calling it again replaces the waiting code |
| `POST /recovery/confirm` | yes | `code`, optional `new_passphrase`, `own_passphrase_ok` as in `/passphrase` | as `GET /recovery`, `state` is now `on`, and the three fields below. Slow (it saves the vault). May be repeated after an error |
| `POST /recovery/off` | yes | `passphrase` (the current one), optional `new_passphrase`, `own_passphrase_ok` | as `GET /recovery`, `state` is `off`, and the three fields below. Slow |
| `POST /recovery/reset` | no | `code`, `answers` (three texts, in the order of the questions), `new_passphrase`, optional `version`, `open_anyway` as in `/unlock` | `reset`: true, `session`, `code`: the **new** code or null, and everything of `/status`. Slow (8 to 20 s) |

After `confirm` and `off`: `passphrase_changed`; `session` (the new token of this window when the passphrase changed; null when it did not, or the vault was locked in the
meantime); and `old_code_opens`:

| Value | An old code together with the answers and an **old copy** of the files (a backup) opens | What the page says |
|---|---|---|
| `none` | nothing: there was no code before | |
| `current` | the vault as it is **now**, because the passphrase stayed the same | "If somebody may know the old code, choose a new passphrase as well" |
| `older` | only vault files saved before | "Backups from before can still be opened with the old code" |

`state`:

| Value | Meaning | What the page offers |
|---|---|---|
| `off` | not set up | set up |
| `on` | works | renew, turn off |
| `missing` | set up, but its file is not on this computer (it does not travel with the Git sync) | "Works only on the computer where you set it up": set it up here, turn off |
| `unfit` | the file here does not belong to the vault as it is now (an older vault was opened, another computer has its own, or the file was changed or damaged) | "Do not rely on this code": renew, turn off |

Errors, besides those of section 7:

| Code, `error` | When | Counts as an attempt |
|---|---|---|
| 422 `RecoveryCodeError` | `confirm`: not the code that was just made. `reset` and `confirm`: not a complete code: the checksum does not fit. A typing error, found without any secret, so it says nothing about the right code. Before any slow work | no |
| 422 `WrongRecoveryError` | code or answers are wrong. The same words and the same time for a wrong code, a wrong answer or both | **yes, together with wrong passphrases** |
| 429 `TooManyAttemptsError`, `VaultBusyError` | as for `/unlock` | |
| 422 `ValidationError` | the new passphrase, an address, a question or an answer is refused (`detail` says why) | no |
| 422 `WrongPassphraseError` | `begin`, `off`: the current passphrase is wrong | yes |
| 409 `RecoveryOutdatedError` | `reset`: code and answers are **right**, but the passphrase was changed elsewhere (another computer, an older recovery file). Nothing was changed. `detail` names the ways on | no |
| 409 `ConflictError` | `confirm` with nothing waiting (it was locked in between: begin again); `reset` without a recovery file | no |
| 503 `VaultFileError` | the recovery file is damaged, or something could not be written | no |

### The reset

1. The page shows the questions and the hint and asks for the code, the answers **and the new passphrase**, all in one call. Without a new passphrase nothing is opened.
2. The vault is saved with the new passphrase. The window is unlocked; all other windows have to unlock again.
3. `code` is a new code for the same questions and answers. **It counts after `/recovery/confirm`; until then the code just used stays valid**, so closing the
   page now locks nobody out. `code` null: the passphrase was changed, but no new code could be made: the old one stays valid, offer a renewal.
   `session` null: changed, but locked in the meantime.
4. Previous versions and backups are not changed and open with the passphrase they were saved with.

When the answer is lost, unlocking with the new passphrase works; repeating the same reset works too.

`state` `versions_only`: `version` is needed, as in `/unlock`, and must be a version saved with one of the last two passphrases. While there is a current file of ours, `version` gets
423 `VaultNeedsCurrentError`.

### What happens when

| Event | Result |
|---|---|
| The passphrase is changed here | the recovery file is written first (new and old), then the vault. The code stays valid |
| It is changed on another computer and arrives through the sync | the code no longer fits: `reset` says so and changes nothing. **Unlocking once with the new passphrase here makes it fit again** |
| `ppos vault set-aside` | the recovery file stays |
| An app backup is restored over a live vault | the live vault stays, and its recovery file (or having none) with it |
| Restored on a new computer | the vault and the recovery file of the backup are used together |
| An older version is opened | same key pair: made to fit. Another: `unfit` |
| A crash at any point | the passphrase valid before or the new one opens the vault, never none; a valid code stays valid until its successor is |
| Turned off or renewed **on another computer** (sync) | the file here moves to `vault/versions/way-back-<number>-<time>.json` (mode 0600, never overwritten, never sent, in every backup like the versions). The app never reads it. Moved back by hand to `vault/vault_recovery.json`, the old code and answers work with it again until the passphrase changes |
| Turned off or renewed | the old code does not work here any more. **An old copy of the recovery file (every backup has one) is not shut out while the passphrase stays the same**: with the old code and the answers it gives the passphrase, also of today's vault. A new passphrase in the same step (`new_passphrase`) shuts it out of everything saved from then on; versions and backups from before stay open to it |

### Binding for the screens

- The questions are written by the owner; suggestions may help, with the advice: "something nobody else knows and you will still know in ten years". Say that **the questions can be read
  without the passphrase**.
- Before it is turned on, in these words: "Somebody with your mailbox and a copy of these files can try answers as fast as their computers allow. Answers that family, friends or the
  internet know protect nothing." Advise full sentences as answers.
- Renewing and turning off offer "My code may have leaked", which asks for a new passphrase in the same step.
- The code, the answers, the address and the new passphrase follow the rules for values: component state only.
- "Open my mail program" uses a `mailto:` link made in the page on a click; next to it "Copy". The mail holds the code and how to use it, not the questions, the answers or the name of the vault's folder.
- Never say which part was wrong. `RecoveryCodeError` may be said at once: "this code has a typing error".

**The screens** (`VaultRecovery.tsx` in the vault's settings, `VaultForgot.tsx` on the locked page, `RecoveryParts.tsx`, `lib/vaultRecovery.ts`). Set-up and renewal have five steps:
what it is and what it cannot do, questions and answers, address and current passphrase, the code, trying it out. The last step asks for the code **and the three answers**: the page compares the
answers with the ones just written, the server checks the code. The rules for answers are said while typing; the server decides. A copied code leaves the clipboard after 30 seconds, like every value.
Typing in these forms counts as use of the vault (one call a minute at most), so that it does not lock under the owner's hands. "Forgot your passphrase?" is on the locked page only when this computer
has a recovery file; without one, the page says that a code works only on the computer where it was made. After the reset the new code is shown and typed back, or the one just used is kept.

## 15. The copy in a private Git repository

**Built** (`domain/vault_sync.py`, `application/vault_sync.py`, `infrastructure/vault_git.py`, `cli_vault.py`).

- **Where:** `<data>/vault-sync/` holds a bare repository and `state.json`. Nothing is ever checked out, so nothing from the other place becomes a file, a
  hook or a filter here. The address is only in the settings of that repository; to see it: `git --git-dir <data>/vault-sync/repo.git remote -v`.
- **Login:** the owner's own SSH key, agent or credential helper. The app asks for nothing and stores nothing. A server that ssh does not know yet has to be confirmed once in a terminal.
- **When:** 20 s after a save, 5 s after the app starts, right after an unlock, and on request. When the other place cannot be reached: again every 10 minutes. There is no
  other regular check, so a change made on another computer arrives at the next of these.

| Here | There | What happens |
|---|---|---|
| same | same | nothing |
| changed, made from the last common state | as last time | ours is sent; the vault may be locked |
| an older version was opened, or an older vault came from a backup | as last time | the two are brought together, once the vault is open: the newer entries and the newer passphrase stay. To really go back, pause or disconnect the sync first |
| as last time | a successor of ours | it becomes the current file, once the vault is open |
| any | an older state of ours | ours is sent on top |
| changed | does not go on from the last common state | merged without deleting anything and with the passphrase of the copy that does go on; `notice` says so |
| changed | changed | merged entry by entry, once the vault is open, saved here, then sent on top |
| any | another vault, or damaged | nothing is changed on either side; it says so |

**Merge.** The last file both had is known, so only real changes count. Different entries and different fields: both changes are kept. **The same field changed twice:** the newer value
is shown, the other one stays in the entry as a field named "… (other computer)", hidden when it was hidden, and both full texts are in the history. An edit wins over a delete. Deleted for
good stays deleted unless the entry was changed on the other side. The same two copies give the same entries on every computer. While a merge runs (a few seconds), a save waits for it as for
another save.

**Two different passphrases:** the one from the other computer is asked for. Of the two, the newer one stays: the one that does not open the last common file.

**Terminal:** `ppos vault sync` (now), `sync status | setup | pause | resume | disconnect`, `vault start-from` on a new computer, `vault check-sheet`. Address and
passphrase are asked for; `--address`, `--passphrase-file` and `--yes` are for scripts.

**The way back in** (section 14): its file is never sent, so a code works on the computer where it was set up. A new passphrase from the other computer keeps it valid: after the sync the file here fits again.

| Since the last common state | After the sync |
|---|---|
| set up on one computer only | stays on there; `missing` on the other |
| set up anew or turned off on one computer | that counts on both. The other one's recovery file is **set aside**, not deleted (section 14), because it would still give the passphrase; `notice` says that its code is no longer valid and where the file is |
| turned off or set up anew on one computer, a new passphrase on the other | the new passphrase stays, and the turning off counts as well, although whoever did it may know only the older passphrase. See below |
| changed on both | the one of the copy whose passphrase stays (with the same passphrase: of the computer that merges). On the other computer the code does not count any more, its file is set aside when that computer takes the merged vault over, and `notice` says so |
| the other copy does not go on from the last common state | what that copy says about it does not count: whoever put it there would be handed every later passphrase |

**Why turning off counts even from the side with the older passphrase.** Two cases look the same: the owner turned it off on one computer, perhaps because the code leaked, and changed the passphrase
on the other; or somebody with an old passphrase and write access wants to take the way back in away. If it did not count, a leaked code would go on giving today's passphrase while the
owner believes it is dead. If it counts, the second case costs little: the merge happens only while the vault is open and after the older passphrase was typed, the owner is told and can set it up
again at once, and the file is still there.

**The notice is stored before the step it tells about.** The order is notice, file set aside, vault. After a kill between them the next run does the rest; after an error all of it is taken back. A notice that was not seen yet is added to, not replaced. Setting the way back in up anew here takes away what the notice says about the old code; a word about an older copy stays until it is read.

**Limits:** a fetch is ended at 1 GiB at set-up and at 256 MiB later, and nothing of what was refused stays here. Whoever can write to the repository can put an older copy there; it is noticed and not taken over, but a computer that starts from it for the first time cannot know that it is old.
If git is stopped in the middle, nothing is half done: a commit counts when the other place has it.
