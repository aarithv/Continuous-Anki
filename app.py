#!/usr/bin/env python3
"""Continuous Anki: browse and drill imported Anki decks in the browser.

Usage:  python app.py [--port 8765] [--host 127.0.0.1] [--data-dir data] [--no-browser]
"""

import argparse
import os
import sys
import tempfile
import threading
import webbrowser

try:
    from flask import Flask, abort, jsonify, request, send_from_directory
except ImportError:
    sys.exit("Flask is not installed. Run:  pip install -r requirements.txt")

from importer import PackageError, Store

BASE_DIR = os.path.dirname(os.path.abspath(__file__))
STATIC_DIR = os.path.join(BASE_DIR, "static")
DATA_DIR = os.path.join(BASE_DIR, "data")

app = Flask(__name__, static_folder=STATIC_DIR, static_url_path="/static")
app.config["MAX_CONTENT_LENGTH"] = 2 * 1024 ** 3  # 2 GB uploads
store = None  # created in main() once the data directory is known


@app.get("/")
def index():
    return send_from_directory(STATIC_DIR, "index.html")


@app.get("/api/decks")
def list_decks():
    return jsonify(store.list_decks())


@app.post("/api/import")
def import_deck():
    upload = request.files.get("file")
    if not upload or not upload.filename:
        return jsonify(error="No file uploaded."), 400
    fd, tmp = tempfile.mkstemp(suffix=".apkg")
    os.close(fd)
    try:
        upload.save(tmp)
        deck = store.import_apkg(tmp, upload.filename)
    except PackageError as e:
        return jsonify(error=str(e)), 400
    except Exception as e:  # surface unexpected parse failures to the UI
        app.logger.exception("import failed")
        return jsonify(error=f"Import failed: {e}"), 500
    finally:
        os.unlink(tmp)
    return jsonify(deck)


@app.get("/api/decks/<int:deck_id>")
def deck_cards(deck_id):
    deck = store.get_deck(deck_id)
    if not deck:
        abort(404)
    data = store.rendered_cards(deck_id)
    data["deck"] = deck
    return jsonify(data)


@app.patch("/api/decks/<int:deck_id>")
def rename_deck(deck_id):
    name = ((request.get_json(silent=True) or {}).get("name") or "").strip()
    if not name:
        return jsonify(error="Name required."), 400
    deck = store.rename_deck(deck_id, name[:200])
    return jsonify(deck) if deck else abort(404)


@app.delete("/api/decks/<int:deck_id>")
def delete_deck(deck_id):
    store.delete_deck(deck_id)
    return jsonify(ok=True)


@app.post("/api/cards/<int:card_id>/grade")
def grade_card(card_id):
    body = request.get_json(silent=True) or {}
    try:
        progress = store.grade_card(card_id, body.get("result"), body.get("replaces"))
    except ValueError as e:
        return jsonify(error=str(e)), 400
    return jsonify(progress) if progress else abort(404)


@app.delete("/api/decks/<int:deck_id>/progress")
def reset_progress(deck_id):
    store.reset_progress(deck_id)
    return jsonify(store.get_deck(deck_id) or {})


@app.get("/media/<int:deck_id>/<path:filename>")
def media(deck_id, filename):
    resp = send_from_directory(store.media_dir(deck_id), filename, max_age=86400)
    # Cards render in sandboxed (opaque-origin) iframes; fonts need CORS.
    resp.headers["Access-Control-Allow-Origin"] = "*"
    return resp


def main():
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("--host", default="127.0.0.1")
    parser.add_argument("--port", type=int, default=8765)
    parser.add_argument("--data-dir", default=DATA_DIR, help="where decks.db and media live")
    parser.add_argument("--no-browser", action="store_true")
    args = parser.parse_args()

    global store
    store = Store(os.path.abspath(args.data_dir))

    url = f"http://{'localhost' if args.host in ('127.0.0.1', '0.0.0.0') else args.host}:{args.port}/"
    if not args.no_browser:
        threading.Timer(1.0, lambda: webbrowser.open(url)).start()
    print(f"Continuous Anki running at {url}  (Ctrl+C to stop)")
    app.run(host=args.host, port=args.port, debug=False, threaded=True)


if __name__ == "__main__":
    main()
