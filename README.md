# Continuous Anki

A local web app for browsing and drilling Anki decks. You import `.apkg` files, then flip through the cards and mark each one *Got it* or *Missed*. The app remembers your results between runs, so later sessions skip cards you already know. There's no spaced-repetition scheduling: you decide when to go again.

## Run

```bash
python3 -m venv .venv && source .venv/bin/activate   # once
pip install -r requirements.txt                        # once
python app.py                                          # opens http://localhost:8765
```

Options: `--port 8765`, `--host 127.0.0.1`, `--data-dir data`, `--no-browser`.

## Features

- **Import**: legacy (`collection.anki2` / `.anki21`) and modern (`collection.anki21b`, zstd) packages, both collection schemas (v11 JSON models, v18 notetype tables), and media (images, audio, fonts).
- **Faithful rendering**: each card is rendered from its note type's templates and CSS inside a sandboxed iframe. This covers Anki's template syntax (fields, `{{#}}`/`{{^}}` sections, `{{FrontSide}}`, special fields, the `text`/`hint`/`furigana`/`kana`/`kanji` filters) and cloze deletions, including nested clozes, hints and `{{#c1}}` conditionals.
- **MathJax**: `\( \)` and `\[ \]`, plus Anki's `[$]`, `[$$]` and `[latex]` tags (converted, best effort). MathJax 3.2.2 is bundled in `static/vendor/` so it works offline.
- **Dark mode** follows the system setting, or you can pick light or dark. Cards get Anki's `nightMode` classes, so note types with night-mode CSS work as they do in Anki.
- **Right/wrong tracking**: after flipping a card, mark it *Missed* (`1`) or *Got it* (`2`). Results are saved in SQLite. Choose which cards to practice:
  - **To learn**: everything you haven't gotten right yet (the default)
  - **Missed**: cards you got wrong last time
  - **All**: the whole deck

  Restarting builds a new pass, so cards you've gotten right drop out. Marking a card right in *All* mode counts the same way, and a card you miss goes back into *To learn*. Each deck can be reset to start fresh.
- Your position, mode and shuffle order are remembered for each deck.

## Controls

| Action | Keys / gesture |
|---|---|
| Flip | Space, Enter, F, or click/tap the card |
| Missed / Got it | 1 / 2 (or the buttons shown after flipping) |
| Next / previous | → / ←, or swipe left / right |
| Shuffle on/off | S |
| Restart (new pass in the current mode) | R |
| Back to decks | Esc |
| Jump | click the progress bar |

## Layout

```
app.py             Flask server + entry point
importer/apkg.py   .apkg parsing (zip, SQLite, media manifest)
importer/render.py Anki template / cloze renderer
importer/store.py  local SQLite storage
importer/protobuf.py  tiny protobuf reader for modern packages
static/            single-page frontend (vanilla JS, no build step)
data/              decks.db + extracted media (created on first run, git-ignored)
```

## Limitations

- Type-in-the-answer fields (`{{type:...}}`) are hidden, because this app has no grading.
- Progress is stored per imported deck. Re-importing the same `.apkg` creates a new deck with fresh progress.
- TTS tags show their text but aren't spoken.
- Image Occlusion note types (Anki 23.10+) depend on Anki's own JavaScript and won't render correctly.
