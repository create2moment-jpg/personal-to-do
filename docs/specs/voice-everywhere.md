# Voice everywhere (B-178)

Goal: the owner speaks instead of typing in any place of the app, after one click of set-up, without a cloud and without a chat model.
Builds on "Speaking instead of typing" (B-141, [speaking.md](../speaking.md)).

## Choices, and why

| Question | Choice | Why |
|---|---|---|
| Engine | `sherpa-onnx` (Apache-2.0, a normal Python package, no compiling) with the model Parakeet TDT 0.6b v3 int8 (CC-BY-4.0, 25 languages) | Tried 2026-12-24 with made speech, 3 German and 3 English sentences with terms such as lidar, radar, encoder: 4 without a mistake that matters, small slips in the German one with "Punktwolke". Whisper base made wrong words in 5 of 6 and wrote words for silence and noise; this one wrote nothing there. |
| Where it runs | A child process that keeps the model loaded, ends after 10 minutes without use and with the app | About 1 GB of memory only while used; a crash in the engine never takes the app along; Cancel ends it at once |
| Other engines | whisper.cpp stays, behind the same port | Nobody who set it up loses it |
| Browser's own speech recognition | Never | It may send the sound to a company |
| Long recordings | Split at pauses (Silero VAD, MIT), at most 20 s a piece | Memory and time stay level; the words of finished pieces can be shown while the rest is worked on |
| Set-up | One button in Settings, or `ppos voice install`: one model, from one fixed address, checked against a fixed SHA-256 | Nothing is fetched without that click; the size and the source are said before |

## Server

- Port `SpeechEngine` (`application/ports.py`): `name`, `ready()`, `transcribe(wav, language, stop, on_part) -> str`, `close()`. Adapters:
  `infrastructure/speech/parakeet.py` (client of the child `infrastructure/speech/worker.py`) and `infrastructure/speech/whisper_cli.py`
  (today's code). `infrastructure/speech/__init__.py` picks: the setting, else the first that is ready, Parakeet first.
- The child: `python -m ppos.infrastructure.speech.worker <model folder>`, small environment (as `piped.py`), length-prefixed frames on
  standard input and output, never the network, never a file. Ends on end of input (also when the app is killed).
- `POST /api/speech/text`: as today, answers `{text}`; up to 10 minutes of sound for a voice note, 2 minutes elsewhere. With
  `?stream=true` one JSON line per finished piece, then the whole.
- `GET /api/speech`: adds `engine`, `can_install`, `install` (`idle`, `fetching` with bytes done and total, `checking`, `failed` with why).
  `POST /api/speech/install`, `DELETE /api/speech/install` (cancel). `ppos voice install|status|remove`, `--from FILE` for a computer
  without internet. A half-loaded file never counts as the model; a wrong checksum removes only what was just fetched.
- The rules of B-141 stay: nothing said is stored or logged, one recording at a time, locked notes and boards only with the lock open,
  a restore stops it, no sound to any other computer.

## Page: one microphone for the whole app

- `lib/voice/` holds one controller for the app (today's `spoken.ts` store, not a hook per place). A place only says how it takes words:
  a `VoiceTarget` (`insert`, `for`, `place`). Ready-made: the rich editor, the Scratchpad, the board's Draw box, **any plain text field**.
- **Hold `Ctrl+Shift+Space` anywhere**, or press the microphone (right dock; phone: the bar). The key can be changed in Settings → Shortcuts.
  - Cursor in a text field or editor: the words go there, as one edit that one Undo takes back.
  - No field: **quick capture** opens with the words in it. Its existing line reader finds day, time, duration, project and person;
    nothing is saved before Enter.
- After speaking: **Insert at once** (new, the default) or **Show me first** (as today), in Settings. If the field has gone or the cursor moved
  to another place meanwhile, the words are always shown first, never put somewhere else.
- Never offered: password fields, everything on the Vault page and in the unlock box, number, date and one-time-code fields, the search box of the vault,
  the share view, read-only and disabled fields, and anything marked `data-no-voice`.
- **Voice note** (Ctrl+K, the capture menu, long press on the microphone): records up to 10 minutes with Pause, shows the words as they come,
  then makes one note: title from the first words, date, home Inbox. The recording is kept with the note only when ticked, off at first.
- A microphone is on only while the red sign is visible, on every page, with the time and Stop. Changing the page never loses words.
- All states are said to screen readers; reduced motion shows a level bar that does not move; 390 px and 1920 px, light and dark.

## Not in this step

Commands by voice ("move this to Monday"), a wake word, telling speakers apart, recording other people in a meeting (D-004, declined), live words letter by letter.

## Tests that must exist

- Real engine test with recorded made speech, run when the model is there, skipped with a reason when not; the rest with a stand-in worker.
- Worker killed, hanging, writing rubbish, too much output, the app killed: no orphan, no lost page, a plain message.
- Install: cancelled, disk full, wrong checksum, cut connection, started twice, an archive with paths outside or links.
- Fields: controlled inputs keep the text after the next draw, Undo once, IME, a field that vanishes, focus moved, two windows.
- No microphone in any place of the "never" list; nothing of a locked note in a message, storage or log.
