"""SQLite storage for imported decks."""

import json
import os
import shutil
import sqlite3
import time

from .apkg import read_package
from .render import render_card

SCHEMA = """
CREATE TABLE IF NOT EXISTS decks (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL,
    source_file TEXT,
    imported_at REAL NOT NULL,
    card_count INTEGER NOT NULL DEFAULT 0,
    note_count INTEGER NOT NULL DEFAULT 0,
    media_count INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS notetypes (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    deck_id INTEGER NOT NULL REFERENCES decks(id) ON DELETE CASCADE,
    anki_id INTEGER,
    name TEXT NOT NULL,
    kind INTEGER NOT NULL,
    css TEXT NOT NULL,
    fields TEXT NOT NULL,
    templates TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS notes (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    deck_id INTEGER NOT NULL REFERENCES decks(id) ON DELETE CASCADE,
    notetype_id INTEGER NOT NULL REFERENCES notetypes(id) ON DELETE CASCADE,
    anki_id INTEGER,
    fields TEXT NOT NULL,
    tags TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS cards (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    deck_id INTEGER NOT NULL REFERENCES decks(id) ON DELETE CASCADE,
    note_id INTEGER NOT NULL REFERENCES notes(id) ON DELETE CASCADE,
    ord INTEGER NOT NULL,
    subdeck TEXT NOT NULL DEFAULT '',
    position INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS cards_deck ON cards(deck_id, position);
CREATE TABLE IF NOT EXISTS card_progress (
    card_id INTEGER PRIMARY KEY REFERENCES cards(id) ON DELETE CASCADE,
    deck_id INTEGER NOT NULL REFERENCES decks(id) ON DELETE CASCADE,
    status TEXT NOT NULL CHECK (status IN ('right', 'wrong')),
    right_count INTEGER NOT NULL DEFAULT 0,
    wrong_count INTEGER NOT NULL DEFAULT 0,
    updated_at REAL NOT NULL
);
CREATE INDEX IF NOT EXISTS progress_deck ON card_progress(deck_id, status);
"""

RESULTS = ("right", "wrong")


class Store:
    def __init__(self, data_dir):
        self.data_dir = data_dir
        self.media_root = os.path.join(data_dir, "media")
        os.makedirs(self.media_root, exist_ok=True)
        self.db_path = os.path.join(data_dir, "decks.db")
        with self._conn() as c:
            c.executescript(SCHEMA)

    def _conn(self):
        c = sqlite3.connect(self.db_path)
        c.row_factory = sqlite3.Row
        c.execute("PRAGMA foreign_keys = ON")
        return c

    def media_dir(self, deck_id):
        return os.path.join(self.media_root, str(int(deck_id)))

    # ------------------------------------------------------------ decks

    _DECK_SELECT = """
        SELECT decks.*,
               COALESCE(SUM(p.status = 'right'), 0) AS learned_count,
               COALESCE(SUM(p.status = 'wrong'), 0) AS missed_count
        FROM decks LEFT JOIN card_progress p ON p.deck_id = decks.id
    """

    def list_decks(self):
        with self._conn() as c:
            rows = c.execute(self._DECK_SELECT + " GROUP BY decks.id ORDER BY imported_at DESC").fetchall()
        return [dict(r) for r in rows]

    def get_deck(self, deck_id):
        with self._conn() as c:
            row = c.execute(self._DECK_SELECT + " WHERE decks.id = ? GROUP BY decks.id", (deck_id,)).fetchone()
        return dict(row) if row else None

    # ------------------------------------------------------------ progress

    def grade_card(self, card_id, result, replaces=None):
        """Record a right/wrong result. `replaces` is the result this one
        overrides (when re-grading a card in the same session), so the
        counters aren't double-counted."""
        if result not in RESULTS or replaces not in RESULTS + (None,):
            raise ValueError("result must be 'right' or 'wrong'")
        with self._conn() as c:
            row = c.execute("SELECT deck_id FROM cards WHERE id = ?", (card_id,)).fetchone()
            if not row:
                return None
            c.execute(
                "INSERT INTO card_progress (card_id, deck_id, status, right_count, wrong_count, updated_at)"
                " VALUES (?, ?, ?, 0, 0, ?)"
                " ON CONFLICT(card_id) DO UPDATE SET status = excluded.status, updated_at = excluded.updated_at",
                (card_id, row["deck_id"], result, time.time()))
            undo = {"right": ", right_count = MAX(right_count - 1, 0)",
                    "wrong": ", wrong_count = MAX(wrong_count - 1, 0)"}.get(replaces, "")
            c.execute(f"UPDATE card_progress SET {result}_count = {result}_count + 1{undo}"
                      " WHERE card_id = ?", (card_id,))
            out = c.execute("SELECT status, right_count, wrong_count FROM card_progress WHERE card_id = ?",
                            (card_id,)).fetchone()
        return dict(out)

    def reset_progress(self, deck_id):
        with self._conn() as c:
            c.execute("DELETE FROM card_progress WHERE deck_id = ?", (deck_id,))

    def rename_deck(self, deck_id, name):
        with self._conn() as c:
            c.execute("UPDATE decks SET name = ? WHERE id = ?", (name, deck_id))
        return self.get_deck(deck_id)

    def delete_deck(self, deck_id):
        with self._conn() as c:
            c.execute("DELETE FROM decks WHERE id = ?", (deck_id,))
        shutil.rmtree(self.media_dir(deck_id), ignore_errors=True)

    def import_apkg(self, path, source_name):
        fallback = os.path.splitext(os.path.basename(source_name or "deck"))[0] or "Imported deck"
        c = self._conn()
        try:
            cur = c.execute("INSERT INTO decks (name, source_file, imported_at) VALUES (?, ?, ?)",
                            (fallback, source_name, time.time()))
            deck_id = cur.lastrowid
            media_dir = self.media_dir(deck_id)
            try:
                pkg = read_package(path, media_dir, fallback)
            except Exception:
                c.rollback()
                shutil.rmtree(media_dir, ignore_errors=True)
                raise

            nt_ids = {}
            for anki_id, nt in pkg["notetypes"].items():
                cur = c.execute(
                    "INSERT INTO notetypes (deck_id, anki_id, name, kind, css, fields, templates)"
                    " VALUES (?, ?, ?, ?, ?, ?, ?)",
                    (deck_id, anki_id, nt["name"], nt["kind"], nt["css"],
                     json.dumps(nt["fields"]), json.dumps(nt["templates"])))
                nt_ids[anki_id] = cur.lastrowid

            note_ids = {}
            for anki_id, note in pkg["notes"].items():
                cur = c.execute(
                    "INSERT INTO notes (deck_id, notetype_id, anki_id, fields, tags)"
                    " VALUES (?, ?, ?, ?, ?)",
                    (deck_id, nt_ids[note["ntid"]], anki_id, json.dumps(note["fields"]), note["tags"]))
                note_ids[anki_id] = cur.lastrowid

            c.executemany(
                "INSERT INTO cards (deck_id, note_id, ord, subdeck, position) VALUES (?, ?, ?, ?, ?)",
                [(deck_id, note_ids[card["nid"]], card["ord"], card["deck"], i)
                 for i, card in enumerate(pkg["cards"])])

            c.execute("UPDATE decks SET name = ?, card_count = ?, note_count = ?, media_count = ?"
                      " WHERE id = ?",
                      (pkg["name"], len(pkg["cards"]), len(pkg["notes"]), pkg["media_count"], deck_id))
            c.commit()
        finally:
            c.close()
        return self.get_deck(deck_id)

    # ------------------------------------------------------------ cards

    def rendered_cards(self, deck_id):
        with self._conn() as c:
            nts = {r["id"]: {"name": r["name"], "kind": r["kind"], "css": r["css"],
                             "fields": json.loads(r["fields"]),
                             "templates": json.loads(r["templates"])}
                   for r in c.execute("SELECT * FROM notetypes WHERE deck_id = ?", (deck_id,))}
            rows = c.execute(
                "SELECT cards.id, cards.ord, cards.subdeck, notes.fields, notes.tags,"
                " notes.notetype_id, p.status, p.right_count, p.wrong_count"
                " FROM cards JOIN notes ON notes.id = cards.note_id"
                " LEFT JOIN card_progress p ON p.card_id = cards.id"
                " WHERE cards.deck_id = ? ORDER BY cards.position", (deck_id,)).fetchall()

        cards = []
        for r in rows:
            nt = nts[r["notetype_id"]]
            q, a = render_card(nt, json.loads(r["fields"]), r["tags"], r["ord"], r["subdeck"])
            cards.append({"id": r["id"], "ord": r["ord"], "notetype": r["notetype_id"],
                          "subdeck": r["subdeck"], "tags": r["tags"], "q": q, "a": a,
                          "status": r["status"], "right_count": r["right_count"] or 0,
                          "wrong_count": r["wrong_count"] or 0})
        notetypes = {str(k): {"name": v["name"], "css": v["css"]} for k, v in nts.items()}
        return {"notetypes": notetypes, "cards": cards}
