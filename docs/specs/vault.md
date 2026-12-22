# Vault for passwords and keys

Status: design and core built, waiting for an independent security review. No API and no screen exist yet.
Backlog: B-076 (this), B-077 (Git sync, recovery sheet), B-078 (one-time codes, import). In code it is called
`secrets_vault`; `Container.vault` is the Markdown vault and is something else.

"**Built**" marks what the core does today. Everything else is a requirement for the next steps.

## 1. What it protects against, and what not

| Situation | Protected? |
|---|---|
| Laptop lost or stolen, vault locked or computer off | Yes. The file is encrypted; its strength is the passphrase (section 4) |
| The vault file, a backup or the Git repository leaks | Yes, same as above, **for every old version too**, with the passphrase each one had. Changing the passphrase later does not protect copies that already leaked |
| Someone reads the app database, search, exports, logs, audit log or AI prompts | Yes: the vault is not in any of them. The only link is the file itself, in backups |
| Another OS user on the computer | Yes: file mode 0600, folder 0700, and the browser must be paired |
| A web page on another site or port | Yes: Origin check, SameSite cookie, bind secret, plus the vault session (section 7) |
| Someone changes the file | Detected: age authenticates every byte. Swapping in a **complete older copy** is detected only while the vault is unlocked; right after a start it cannot be |
| Someone looks at the screen | Partly: values are hidden until asked for. Titles, user names and web addresses are visible while unlocked |
| Someone uses the computer while the vault is unlocked | **No**, until the idle lock. Changing the passphrase does need the current one |
| Malware running as the owner | **No.** It can record the passphrase or read memory. True of every password manager |
| A browser extension with access to pages | **No.** It can read what the page shows and what is typed. Use a browser profile without extensions |
| Memory written to swap or hibernation | **No**, unless the disk is encrypted. Full-disk encryption is recommended |
| Forgotten passphrase | **No recovery exists** (section 11) |

What an observer of the encrypted file learns: its size (rounded up to 4 KiB), when it was saved, how often, and the
cost setting. Not the number of entries, titles or addresses.

## 2. The file

- **Where:** `<data folder>/vault/vault.age`. Mode 0600 in a 0700 folder. A symbolic link is refused.
- **Outer format:** age v1, binary, passphrase (`scrypt`) recipient. Opens with the public tool:
  `age -d vault.age`. Before any work the header is checked: exactly one `scrypt` recipient, cost at most 2^22.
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
- Limits: 64 KiB per value (1,000 characters for title, user name and field name), 100 custom fields, 16 MiB in total.
  A change over a limit is refused with a clear message; reading never enforces them.

### Library: `pyrage` 1.4.0

| Check | Result (2026-12-22) |
|---|---|
| Licence | MIT; it wraps the Rust `age` crate (MIT or Apache-2.0) |
| Wheels | manylinux2014 x86_64 and aarch64, `abi3` for Python 3.10 and later; also macOS and Windows. About 0.9 MB |
| Maintenance | 1.0 in 2022, 1.3 in June 2025, 1.4.0 in August 2026. One main maintainer: the fallback is that the file format is public and has other implementations |
| Bundled Rust libraries | All permissive, by the component list in the wheel |
| Known vulnerabilities | **Not checked**: the advisory database was not reachable from the build machine |

It fits, with three properties that shaped the design:

1. **It holds Python's global lock while it works** (measured: every other thread stops for 1.2 s). It also needs 0.5 to 1 GB
   for that time. So it runs in a **short-lived child process**: the app keeps answering, and running out of memory ends the
   child, not the server.
2. **The cost cannot be chosen.** It aims at one second, from one very short measurement, so a busy moment can produce a
   much weaker file. The app reads the cost from the header and tries again (section 4).
3. **It refuses files 16 times more costly than its own measurement.** A busy moment can refuse a good file, so this error is
   retried and never reported as a wrong passphrase.

## 3. Saving

**Built.** In this order, under a lock file (`flock`) that also covers a second running copy of the app:

1. Compare the file on disk with the one that was opened (SHA-256). If it changed, see section 5.
2. If the bytes on disk are not among the previous versions yet (a restored file), copy them there.
3. Encrypt. Write the result to `vault/versions/vault-<time>-<sha256>.age` (temporary file, `fsync`, rename, `fsync` of the folder).
4. The same for `vault.age`.

A crash at any point leaves a complete old file or a complete new one. After a crash between 3 and 4 the change the user was
never told about is still in the versions. Every state ever saved is there, including the current one, so replacing `vault.age`
from outside cannot lose anything. Versions are never removed automatically. The name holds the checksum, so a damaged version is recognised
without the passphrase.

**A new vault and a new passphrase** are opened again and compared before they replace anything.

**Damaged file:** nothing is written, and the vault stays closed with "this file is damaged". Damage in the first lines looks the same as
a wrong passphrase, so that message mentions both when the file matches no known version. The way back is
**Open a previous version**: the damaged file is copied to the versions first. A missing `vault.age` with versions present
is never answered by creating an empty vault.

## 4. Passphrase

- **Proposed: six random words** from the EFF long list (7,772 words after leaving out those with a hyphen): 77 bits. Made with
  `secrets`.
- **Own passphrase:** at least 16 characters, at least 8 different ones, no line breaks or control characters, no space at the
  start or end. This is a floor, not a measure of strength: a quotation passes it. The screen must recommend the words and say why.
- Unicode is normalised (NFC), so the same letters typed on another keyboard work.
- **Cost:** scrypt with r=8, p=1 and N usually 2^19 or 2^20 (today's note lock: 2^15). age's own default is 2^18. Below 2^18 the
  app tries up to three times and keeps the strongest; below 2^15 it refuses to save. At 2^18 a guess needs 256 MB. Six random
  words are far out of reach even at a million guesses a second; a reused or invented password may not be.
- **Wrong attempts:** five free, then a wait of 2, 4, 8 … up to 300 seconds, for everyone, also for the correct passphrase.
  One attempt at a time, so many requests cannot use up the memory. This slows guessing through the app only; it resets
  on restart and does nothing against someone who has the file.
- **Changing it** needs the current one and counts as an attempt. Previous versions, backups and Git still open with the old passphrase.
  If it was exposed: change the passwords **inside** the vault as well.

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

## 6. Keys in memory, and the limits

While unlocked the server holds the passphrase and the decrypted entries. Each save needs the passphrase, because an age
passphrase file has no other key.

- **Built:** no secret in any `repr`, error or log; the vault code writes no log. The child gets the passphrase through a
  pipe (never arguments, environment or a file), has core dumps off, and ends after one operation.
- Python cannot promise to erase text. The held passphrase is overwritten on lock; the copy from the request, the decoded
  entries and copies made by the interpreter stay until their memory is reused.
- The browser is the same: an answer that was shown may stay in its memory. Values are kept in component state only, dropped on
  hide, lock and leaving the page. Never in the query cache, `localStorage`, `sessionStorage`, IndexedDB, the URL or the service worker cache.
- Core dumps should also be switched off for the server itself (next step).

## 7. API (next step)

Prefix `/api/secrets-vault`. Every answer: `Cache-Control: no-store`. Values only in bodies, never in a URL.

| Call | Sends to the browser |
|---|---|
| `GET /status` | exists, unlocked, seconds left, idle minutes. Does not count as use |
| `POST /create`, `/unlock`, `/lock`, `/passphrase` | status |
| `GET /entries` | id, kind, title, user name, web address, dates, revision, whether a secret exists. **No secret values** |
| `GET /entries/{id}` | the same plus custom field names, values of fields not marked hidden, and the dates of old values |
| `POST /entries/{id}/reveal` | **one** value: the secret, the note text or one field, current or from history |
| `POST /entries`, `PATCH /entries/{id}` | the entry without values |
| `POST /entries/{id}/delete`, `/restore`, `/delete-forever` | the entry without values, or nothing |
| `POST /generate` | one generated value |
| `GET /versions`, `POST /versions/{name}/open` | time, size, intact |

- **CSRF and pairing:** the existing checks apply. In addition: refuse the vault on a network bind and with
  `PPOS_REQUIRE_PAIRING=false`, and refuse the API token of scripts (it lies in a file).
- **Vault session:** unlocking returns a random token that the window keeps in memory and sends as a header with every vault
  call. So another paired browser or a stolen cookie cannot read an unlocked vault, and each window unlocks for itself.
- **Errors never repeat input.** FastAPI's validation answer contains the rejected value: the vault routes need their own
  handler, and models with `hide_input_in_errors` and `SecretStr`.
- **Audit log:** only "unlocked", "locked", "changed", without titles, ids or counts.
- Not in: search, assistant, meaning index, command menu, `ppos export`, Markdown vault, diagnostics report.

## 8. Clipboard on Linux

- Copy, then clear after 30 seconds with a visible countdown.
- A page may write to the clipboard only while it has the focus, and usually may not read it. So clearing can fail when
  another window is in front, and it cannot know whether something else was copied since. The page clears when it gets the focus
  back and says "The password may still be on the clipboard" until it did.
- **Clipboard managers** (Klipper, CopyQ, GNOME extensions) keep a history. A web page cannot prevent that. The user is told once.

## 9. Idle lock

- **Built:** 5 minutes by default (1, 5, 10, 15, 30, 60). Only real use counts, never status checks. A timer drops the
  data; it does not wait for the next request. The clock keeps running during suspend, so a laptop that was closed is locked when opened.
- Every window: count down from `status`, blank the values at once when it ends or when any window locks (`BroadcastChannel`, plus
  the 423 answer), and keep unsaved input in memory until unlocked again.
- "Lock now" is always visible. It works at once, also during a save (the save finishes).

## 10. Backup and restore

- **Built:** `vault/` with all versions is part of every backup, encrypted as it is. The archive takes a copy first, so a save during a
  backup cannot spoil its checksum. An unencrypted app backup still holds only the encrypted vault.
- **Required before the first screen ships:** restoring an older app backup must not roll the vault back. If there is a
  live vault it stays, and the one in the archive is added to its versions; without one (new computer), the
  archive's vault is used. Today a restore replaces the whole data folder. The replaced vault is then in the safety backup only.
- After a restore the vault is locked (`reload()`, **built**; the restore route has to call it).
- Works fully without Git. Sync (B-077) is off until it is set up, commits `vault.age` only, and checks the header first.

## 11. What the user is told, plainly

At creation; the first one has a box to tick:

1. **If you forget this passphrase, everything in the vault is lost. Nobody can recover it, and there is no reset.**
2. Write it on the recovery sheet and keep the paper somewhere safe, not with the laptop.
3. While the vault is open, anyone at this computer and any malicious program can read it.
4. Old copies open with the old passphrase, also after you change it. So choose a strong one now.
5. This vault has not been audited like established password managers. Bank and main e-mail logins are better kept there.

**Recovery sheet** (B-077): one printed page with the name of the file and where it is, how to open it without this app
(`age -d vault.age`), and **an empty line to write the passphrase by hand**. The app does not print the passphrase: it would pass through
the print queue and maybe a PDF. After setup, and later on request, "Check my sheet" asks for the passphrase and
confirms it opens the file.

## 12. Generator

**Built.** Uses `secrets` only. Random: 8 to 128 characters (default 20) from chosen groups, at least one of each group, optionally without
look-alikes (`0 O o 1 l I |`). Words: 4 to 12 (default 6). Reports the bits. Every allowed result is equally likely.

## 13. Open choices

| # | Choice | Recommendation and reason |
|---|---|---|
| 1 | **One passphrase file, or a key file plus a data file.** age also allows a random key that encrypts the data, itself locked by the passphrase. Saves would be instant and the passphrase would not stay in memory | One file. It is what was approved, one file cannot get out of step with another, and it opens with one command. Price: about 1 to 3 s per save (in the background) and the passphrase in memory. Whoever reads that memory has the entries anyway |
| 2 | Vault session per window (section 7) | Yes. Price: unlocking in each window |
| 3 | Restore keeps the live vault (section 10) | Yes. Going back to last week's tasks must not take back this week's passwords |
| 4 | Previous versions grow without limit, also inside each backup. 200 entries are roughly 100 KB per save | Keep all, show the total size, offer "Remove versions older than …" on request. Look again if it passes 100 MB |
| 5 | Clipboard clearing by the server (`wl-copy`, `xclip`), which works without focus | Not in the first version: more programs that see the secret. Decide after using it |
| 6 | Print the passphrase on the recovery sheet | No, write it by hand |
| 7 | Refuse to save below 2^18 | No, below 2^15 only. On a slow computer refusing would lose the entry; six words are safe either way. Show a hint |
| 8 | Maximum open time, regardless of use | Not now; the idle lock covers it. Locking with the screen (D-Bus) is the better next step |
