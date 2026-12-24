# Speaking instead of typing

The app turns speech into words on your own computer. No cloud, no chat model, and the browser's own speech
recognition is never used.

## Set up: one click

**Settings → Notes → Speaking → Set up voice**. It adds the speech engine (sherpa-onnx, about 17 MB from PyPI) to the
app's own environment, then fetches the model Parakeet TDT 0.6b v3 (about 490 MB from github.com, checked against a
fixed SHA-256, about 700 MB on disk) into `~/.local/share/ppos-speech`, and switches speaking on. Nothing is fetched
without that click. A cut connection is gone on from at the next try; **Cancel** removes what was fetched.

In a terminal: `ppos voice install | status | remove` (or `commands/voice.sh`). Without internet:
`ppos voice install --from FOLDER`, the folder holding `sherpa-onnx-nemo-parakeet-tdt-0.6b-v3-int8.tar.bz2` and
`silero_vad.onnx` from the [release page](https://github.com/k2-fsa/sherpa-onnx/releases/tag/asr-models), and, if the
engine is not installed yet, the two packages (`pip download -r requirements-voice.lock` on a computer of the same kind).

The engine is no dependency of the app: an installation or an update never fails because of it. Where there is no
ready-made package (for example musl systems such as Alpine, or 32-bit ARM), the set-up says so; use whisper.cpp
below. In the Docker image it is not included.

## What to expect

- Languages: the model hears 25, German and English among them, and recognises which one by itself.
- One language at a time: a recording is cut at its pauses. Switching language without any pause can lose a sentence.
- A piece with much fewer words than its speech suggests is heard again in small cuts; if it still gives almost
  nothing, the answer says that a part was not understood.
- **My words** (Settings → Notes → Speaking): one word or name a line, at most 200, spelled as you want it. The engine
  then prefers them ("Lidar" instead of "LIDA"); recognising takes about twice as long. Words with letters the model
  does not know are left out. People and project names are not added by themselves.
- Recordings of up to 2 minutes, a voice note up to 10.
- About 1 GB of memory while in use; the model is let go after 10 minutes without use.

## The other way: whisper.cpp

[whisper.cpp](https://github.com/ggml-org/whisper.cpp) with a model file that you put there yourself; the app installs
and downloads nothing for it. **My words** are not passed to it.

Marked **tried** below: run while this was built (Ubuntu 24.04, whisper.cpp 1.7.6, no graphics card), with whisper.cpp's
own empty test model, so no speech was recognised. Marked **not tried**: not run.

### 1. Build the program

```sh
sudo apt install build-essential cmake curl            # not tried (they were there already)
mkdir -p ~/src && cd ~/src
curl -L -o whisper.tar.gz https://github.com/ggml-org/whisper.cpp/archive/refs/tags/v1.7.6.tar.gz   # tried
tar -xzf whisper.tar.gz && cd whisper.cpp-1.7.6        # tried
cmake -B build -DCMAKE_BUILD_TYPE=Release -DBUILD_SHARED_LIBS=OFF     # tried
cmake --build build -j4 --target whisper-cli           # tried (with -j2)
mkdir -p ~/.local/bin && cp build/bin/whisper-cli ~/.local/bin/       # tried in another folder
```

`-DBUILD_SHARED_LIBS=OFF` makes one program that still works when it is copied elsewhere.

### 2. Fetch a model (German and English)

Take the files without `.en` in the name: those hear English only.

| File | Size | |
|---|---|---|
| `ggml-small.bin` | about 466 MB | suggested |
| `ggml-base.bin` | about 142 MB | quicker, more mistakes |

```sh
mkdir -p ~/.local/share/ppos-speech
cd ~/src/whisper.cpp-1.7.6
sh ./models/download-ggml-model.sh small ~/.local/share/ppos-speech   # not tried: the model host was blocked
sh ./models/download-ggml-model.sh base ~/.local/share/ppos-speech    # not tried
```

The script fetches from huggingface.co. **Put only model files you trust in that folder**: the program reads the whole
file, and a made-up one could make it misbehave. With both there, `small` is used.

### 3. Tell the app, if needed

The app looks for `whisper-cli` on its `PATH` and for the model in `~/.local/share/ppos-speech`. If the app is started
from a menu or a service, `~/.local/bin` may not be on its `PATH`; then add to `.env` in the install folder:

```
PPOS_SPEECH_PROGRAM=/home/you/.local/bin/whisper-cli
PPOS_SPEECH_MODEL=/home/you/.local/share/ppos-speech/ggml-base.bin
```

Restart the app after changing `.env`.

### 4. Try it

1. **Settings → Notes → Speaking**: with **Engine used** on Automatic, a whisper.cpp named in `.env` comes first,
   then the built-in engine, then a whisper.cpp found by itself. Press **Try it** (not tried with a real model).
2. Switch **Speaking instead of typing** on; the **Spoken language** row shows while whisper.cpp is used.
3. Open a note, hold `Ctrl+Shift+Space`, say a sentence, let go: the words go in, and one Undo takes them back. With **After speaking** set to "Show me first" you correct what was heard and press **Insert**.

The browser asks once for the microphone. It gives one only on `http://127.0.0.1` (or `localhost`) and over https, so not
from a phone over plain http.

## Dates said aloud

In quick capture only, and only in words that came by voice: today, tomorrow, the day after, weekdays ("by Friday" is a
due date), "next week" (its Monday), "in 3 days",
"December 15", "am 15. Januar", "on the 5th" (the next one to come), "at 3pm", "um 14:30", "halb vier", "for 30 minutes", "remind me to". Each reading is a chip. "At three" asks
03:00 or 15:00 and sets no time until you pick. There is no separate reminder: a task with a time is one the app reminds
you of, when reminders are on.

Handing a task over is read too, when it is said so: "hand this to Sam", "delegate to Sam", "this is with Sam", "liegt bei
Sam". The chip says **With Sam**; "lunch with Sam" stays words. A name that nobody or two people have is asked about.

## Voice notes

**Ctrl+K → Voice note**, the sound-wave button in quick capture, or hold the microphone. Up to 10 minutes; **Stop** makes
one note in the Inbox (started on a project's page, it is filed in that project). While you talk, the sound is cut at a pause every 15 to 30 seconds (at 40 at the latest, then at
the quietest moment) and each cut is turned into words at once, one at a time; Stop sends only the rest. A cut that fails
is tried again; if it still fails, the gap is marked and nothing is saved until you choose: **Try again** sends the whole
sound. Escape does not end or discard it. The sound stays in the page's memory until the note is made, and
is stored only when **Keep the recording with the note** is ticked (as a WAV file with the note, about 2 MB a minute).

## Where a voice note holds back

Begun over a locked note or board, it is locked with it: with the lock closed the sign offers only **Unlock**, and it is
saved as a locked note afterwards. On the Vault page it pauses. Over a presentation it shows no words.

## What happens to the sound

It goes from the browser to the app on your computer and to the engine on its standard input. It is not saved and not
logged, and it goes to no other computer. The engine gets no setting and no key of the app, and it is stopped when you
cancel, close the page, lock the note or close the app.

Leaving a note, pad or board ends the recording, and the words wait for you there: a message says so (without the words),
and the browser asks before the page is closed. Until you insert or discard them, the words, or the recording when it could
not be turned into words, are only in the memory of that page: never in the browser's storage. After a crash they are gone.
If the note, pad or board was deleted meanwhile, Show opens them in a box to copy or make a note of (a locked one, with the
lock open, for a locked note).
For a locked note they are not shown while the lock is closed.
