# Speaking instead of typing: setting it up on Linux

The app turns speech into words with [whisper.cpp](https://github.com/ggml-org/whisper.cpp) on your own computer. You put
the program and a model file there; the app installs and downloads nothing.

Marked **tried** below: run while this was built (Ubuntu 24.04, whisper.cpp 1.7.6, no graphics card), with whisper.cpp's
own empty test model, so no speech was recognised. Marked **not tried**: not run.

## 1. Build the program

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

## 2. Fetch a model (German and English)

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

## 3. Tell the app, if needed

The app looks for `whisper-cli` on its `PATH` and for the model in `~/.local/share/ppos-speech`. If the app is started
from a menu or a service, `~/.local/bin` may not be on its `PATH`; then add to `.env` in the install folder:

```
PPOS_SPEECH_PROGRAM=/home/you/.local/bin/whisper-cli
PPOS_SPEECH_MODEL=/home/you/.local/share/ppos-speech/ggml-base.bin
```

Restart the app after changing `.env`.

## 4. Try it

1. **Settings → Notes → Speaking** names the program and model it found. Press **Try it** (not tried with a real model).
2. Switch **Speaking instead of typing** on, choose the language.
3. Open a note, hold `Ctrl+Shift+Space`, say a sentence, let go: the words go in, and one Undo takes them back. With **After speaking** set to "Show me first" you correct what was heard and press **Insert**.

The browser asks once for the microphone. It gives one only on `http://127.0.0.1` (or `localhost`) and over https, so not
from a phone over plain http.

## What happens to the sound

It goes from the browser to the app on your computer and to the program's standard input. It is not saved and not logged.
The program gets no setting and no key of the app, and it is stopped when you cancel, close the page, lock the note or
close the app.

Leaving a note, pad or board ends the recording, and the words wait for you there: a message says so (without the words),
and the browser asks before the page is closed. Until you insert or discard them, the words, or the recording when it could
not be turned into words, are only in the memory of that page: never in the browser's storage. After a crash they are gone.
If the note, pad or board was deleted meanwhile, Show opens them in a box to copy or make a note of (a locked one, with the
lock open, for a locked note).
For a locked note they are not shown while the lock is closed.
