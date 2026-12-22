# Vault for passwords and keys

Status: core and API built and reviewed independently in two rounds (2026-12-22), the findings are fixed. The page "Vault" is built (G Y) and not reviewed yet.
Backlog: B-076 (this, with the recovery sheet), B-077 (Git sync), B-078 (one-time codes, import). In code it is called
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
| Forgotten passphrase | **No recovery exists** (section 11) |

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
  One attempt at a time, so many requests cannot use up the memory. This slows guessing through the app only; it resets
  on restart and does nothing against someone who has the file.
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
| `POST /create`, `/unlock`, `/passphrase` | status and the session token of this window (null: done, but locked in the meantime). `/create` with `suggest` only proposes random words. `/unlock` with `version` opens a previous version and makes it the current file; `open_anyway` after `VaultCostlyError` |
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
2. **Vault session.** All but `status`, `create`, `unlock` and `lock` need the header `X-PPOS-Vault`: 256 random bits for each window. The server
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
9. **Audit log:** exactly the words "unlocked", "locked" (also when the time was up) and "changed", without id, title or count. A wrong passphrase is not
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
- **Copying a user name or an address** replaces the password on the clipboard, so the countdown ends. The same for anything else copied in the page.
- **Going to another site or closing the window** with something typed and not saved: the browser asks first. Then it is gone.
- **The command menu** can open the page, start an entry and lock. It never sees an entry.

### Binding for the Git sync (B-077, not built; a test for each)

- Off until the user sets it up; the vault works fully without Git.
- **Once sync is on, the passphrase must be the generated words** or pass a stronger rule than section 4; setup asks for a new one if needed, before the first commit.
- The setup screen says: the remote keeps every version for ever; **changing the passphrase later does not protect what the remote already has**;
  and the times of the commits show when each save was made.
- **Only `vault.age` is ever committed**, in a repository of its own; anything else in it stops the sync.
- Before a commit: the header is one age passphrase recipient and the cost is between 2^18 and 2^22. A weaker file waits for the next save.
- **A pulled file gets the header and cost check first, then is copied to `versions/`, before anything else happens with it.** It is treated as "changed
  outside" (section 5): never merged, never adopted silently, never unlocked by itself.
- Git runs with a fixed list of arguments, no shell, a cleaned environment, and hooks, filters and external helpers of the repository off.
- **The address of the remote and its credentials never appear in a log, an error or the audit log.**
- The commit message and author hold no titles, counts or private name.
- **"Check my sheet"** (section 11) asks for the passphrase as written on the recovery sheet and confirms that it opens the file: offered at setup and later on request.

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
- Works fully without Git. Sync (B-077) is off until it is set up, commits `vault.age` only, and checks the header first.

## 11. What the user is told, plainly

At creation; the first one has a box to tick:

1. **If you forget this passphrase, everything in the vault is lost. Nobody can recover it, and there is no reset.**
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
