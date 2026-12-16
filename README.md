# Qwen Book TTS

English · **Русский: [README.ru.md](README.ru.md)**

Turn FB2 books into MP3 audiobooks with the Qwen3-TTS neural network. Local server + UI in a dedicated window (pywebview / Edge in app mode).

## Quick start

1. Run **`install.bat`** — if `python\` is missing, it first downloads a portable Python 3.12 (~47 MB, python-build-standalone), then installs the environment into that same folder (the system Python is not used). About 3 GB is downloaded (PyTorch CUDA) — one time only.
2. Run **`run.bat`** — the app window opens.
3. **Narration** tab: choose a book → choose a voice → **Narrate book**. On the very first run the model (~2.5 GB) is downloaded automatically.

Launch options: `run.bat --mock` (synthesis stub, no GPU), `--browser` (in a regular browser), `--no-window` (server only), `--port 8777`.

## How it works

1. The FB2 file is parsed into chapters (by `<section>`); chapters longer than **Part size** are split into equal parts.
2. Text is cleaned up and cut into sentence chunks (≈300 characters); chunks are fed to the model in batches.
3. Audio is streamed into MP3 (24 kHz mono, 96 kbps by default) and joined with pauses.
4. Files go to `<output folder>/<Book title>/part_001.mp3, part_002.mp3 …` with ID3 tags (chapter title, book, author, track number, cover from the FB2).
5. Progress can be interrupted and resumed later: finished parts are skipped (see `state.json` in the book folder).

## Job queue

Several books can be queued — jobs run one at a time, in FIFO order. The **Job queue** card on the **Narration** tab lists all jobs: queued jobs have a **Remove** button (take out of the queue), the running one has **Stop**, finished ones have **Dismiss** (removes the row from the list; files in `output/` stay). Click a row to open that job's progress, log and parts. You can add another book at any time — the new job joins the queue without interrupting the current one.

## Voices

- **Built-in (9)** — CustomVoice model speakers (Aiden, Ryan, Uncle_Fu, Vivian, Serena, Dylan, Eric, Ono_Anna, Sohee). The narration language comes from the book (ru/en).
- **Voice by description** — a text prompt for the VoiceDesign model (1.7B, ~4.5 GB). The resulting sample becomes a clone that narrates the whole book (stable timbre).
- **My voice (clone)** — upload a recording (3 seconds or more) + its transcript. The transcript can be recognized by a local Whisper (`http://127.0.0.1:10300`, OpenAI-compatible `/v1/audio/transcriptions`).
- Every voice has a «▶» button to play a sample (a short text in the language of the selected book).

## Footnotes

With **Narrate footnotes** enabled, a footnote is replaced in place by «Примечание! » + the footnote text, sped up by the **Footnote speed-up** factor (resampling; 1.1 sounds a bit faster and higher). The footnote markers (numbers) are not read.

## Stress marks (Russian)

- The `stress_ru.txt` dictionary (edited on **Settings → Stress dictionary**): lines like `слово=сло́во`, the stress mark is the combining acute U+0301 right after the stressed vowel. Dictionary words are substituted into the text before synthesis, case is preserved. The starter dictionary has ~100 commonly mispronounced words (звони́т, догово́р, жалюзи́, …).
- **Important:** regular Qwen3-TTS models do not understand the stress mark and distort marked words. That is why stress marks are enabled by choosing the **“1.7B + Ru-Stress”** model (in the model list on the Narration tab or in settings) — the checkpoint `siriusfreak/qwen3-tts-12hz-1.7b-ru-stress-cf` (1.7B Base + LoRA Ru-Stress-CF), which follows the mark (96–100% per the model authors' measurements).
- Stress marks are applied to Russian books with “by description” / “clone” voices only (Base mode). For built-in presets (CustomVoice) marks are not substituted. The model is downloaded with a button in **Settings → Models** or automatically on first use.

## Models

| Key | Repository | Size | Purpose |
|---|---|---|---|
| custom_voice_0.6B | Qwen/Qwen3-TTS-12Hz-0.6B-CustomVoice | 2.5 GB | built-in voices (default) |
| base_0.6B | Qwen/Qwen3-TTS-12Hz-0.6B-Base | 2.5 GB | own voice / design clone |
| voice_design_1.7B | Qwen/Qwen3-TTS-12Hz-1.7B-VoiceDesign | 4.5 GB | voice by description |
| custom_voice_1.7B | Qwen/Qwen3-TTS-12Hz-1.7B-CustomVoice | 4.5 GB | presets in higher quality |
| base_1.7B | Qwen/Qwen3-TTS-12Hz-1.7B-Base | 4.5 GB | clone/design in higher quality |
| base_1.7B-ru | siriusfreak/qwen3-tts-12hz-1.7b-ru-stress-cf | 4.6 GB | Russian stress marks from the dictionary (description / clone voices) |

Models are stored in `models/` (the `HF_HOME` variable); status and download buttons are on **Settings → Models**. The 1.7B model to use for narration is chosen in the settings (the default model).

## Folder structure

```
app.py            entry point (server + window)
install.bat       environment installation
run.bat           launcher
python\           portable Python 3.12 (windows x64)
engine/           fb2.py, textproc.py, tts.py, audio.py, voices.py, jobs.py, whisper.py
server/           api.py (FastAPI), settings.py
web/              index.html, app.js, i18n.js, style.css
books/            books (.fb2)
models/           downloaded models
voices/           user voices (voices.json + ref.wav)
output/           finished MP3s (one folder per book)
settings.json     settings (created on first save)
```

## Settings (briefly)

- **Output folder** — where MP3 files go (default `output/`).
- **Part size** — 15000 characters (~17–18 minutes of audio); 0 — don't split chapters.
- **Chunk size / batch** — synthesis granularity (300 characters / 4 chunks). On OOM, lower the batch or the chunk size.
- **Pauses** — between sentences / paragraphs / verse lines.
- **Model / Device / attn / dtype** — `0.6B`, `1.7B` or `1.7B-ru` (1.7B + Ru-Stress, Russian stress marks), `cuda` (0) / `cuda:1` / `cpu`, `sdpa` (Windows) / `flash_attention_2`, `auto` (bf16/fp16). The model can also be switched right on the Narration tab.
- **Whisper URL** — the server used to transcribe sample text.
- **Interface language** — the RU/EN selector in the top-right corner (also saved in `settings.json` as `ui_lang`). Only the interface is translated: job log messages, model and voice names are not.

Changes to `models_dir`, `device`, `attn`, `dtype` apply after a restart.

## Repository and development

- Code: `engine/` (logic), `server/` (API), `web/` (interface), `app.py` (entry).
- Environment variable `QB_TTS_SETTINGS` — path to an alternative settings file (for tests, so the working `settings.json` is not touched).
- Not in git: `python/`, `models/`, `voices/`, `output/`, `books/`, `settings.json` (see `.gitignore`).
- Server without a GPU (synthesis stub — handy for UI and pipeline debugging): `python\python.exe app.py --mock --no-window --port 8777`, then open `http://127.0.0.1:8777/`.
- Syntax check: `node --check web/app.js`; `python -m py_compile app.py server/*.py engine/*.py`.
- Extension points: book format — `engine/fb2.py`; text cleaning/cutting — `engine/textproc.py`; synthesis parameters — `engine/tts.py` + `server/settings.py`; interface — `web/`.

## Troubleshooting

- **“cuda: False” after install.bat** — check the NVIDIA driver (a recent one is required) and that torch with CUDA got installed (`pip show torch` → +cu128).
- **`CUDA out of memory`** — lower **Batch** to 1–2, **Chunk size** to 200, or choose 0.6B, or click **Unload model from memory** (pre-unloading also frees VRAM when switching models).
- **The window did not open** — the app will open Edge/Chrome in window mode by itself; if that fails, it opens a browser tab (the address is printed to the console).
- **First run takes long**: the model is being downloaded — check **Settings → Models** or the engine log in the console.
- **Whisper does not respond** — make sure the whisper container is running and the address in the settings is correct.

## License

MIT — see [LICENSE](LICENSE).
