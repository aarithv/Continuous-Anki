"""Read Anki .apkg / .colpkg packages.

Supports:
  * legacy packages   (collection.anki2 / collection.anki21, JSON media map)
  * modern packages   (collection.anki21b, zstd-compressed, protobuf media map)
and both collection schemas (v11 with JSON models/decks in the `col` table,
and v18 with separate notetypes/fields/templates/decks tables).
"""

import json
import os
import shutil
import sqlite3
import tempfile
import zipfile

from . import protobuf

try:
    import zstandard
except ImportError:  # only needed for modern packages
    zstandard = None


class ImportError_(Exception):
    """Raised for packages we can't read; message is shown to the user."""


def _zstd_copy(src, dst):
    if zstandard is None:
        raise ImportError_(
            "This deck uses Anki's newer package format, which needs the "
            "'zstandard' package: pip install zstandard")
    zstandard.ZstdDecompressor().copy_stream(src, dst)


def _safe_media_name(name):
    if not name or name in (".", "..") or "/" in name or "\\" in name or "\x00" in name:
        return None
    return name


def _package_version(zf):
    """1/2 = legacy formats, 3 = modern (zstd + protobuf)."""
    if "meta" not in zf.namelist():
        return 2 if "collection.anki21" in zf.namelist() else 1
    meta = protobuf.parse(zf.read("meta"))
    return protobuf.get_int(meta, 1, 1)


def _media_manifest(zf, version):
    """Return list of (zip_member_name, real_filename)."""
    if "media" not in zf.namelist():
        return []
    raw = zf.read("media")
    if version >= 3:
        if zstandard is None:
            raise ImportError_("Install 'zstandard' to import this deck: pip install zstandard")
        raw = zstandard.ZstdDecompressor().decompressobj().decompress(raw)
        entries = []
        for idx, entry in enumerate(protobuf.parse(raw).get(1, [])):
            msg = protobuf.parse(entry)
            name = protobuf.get_str(msg, 1)
            legacy = msg.get(255)
            member = str(legacy[0]) if legacy else str(idx)
            entries.append((member, name))
        return entries
    try:
        mapping = json.loads(raw.decode("utf-8") or "{}")
    except ValueError:
        return []
    return list(mapping.items())


def _extract_collection(zf, version, tmpdir):
    names = zf.namelist()
    dest = os.path.join(tmpdir, "collection.db")
    if "collection.anki21b" in names:
        with zf.open("collection.anki21b") as src, open(dest, "wb") as dst:
            _zstd_copy(src, dst)
    elif "collection.anki21" in names:
        with zf.open("collection.anki21") as src, open(dest, "wb") as dst:
            shutil.copyfileobj(src, dst)
    elif "collection.anki2" in names:
        with zf.open("collection.anki2") as src, open(dest, "wb") as dst:
            shutil.copyfileobj(src, dst)
    else:
        raise ImportError_("No Anki collection found in this file. Is it an .apkg?")
    return dest


def _read_notetypes_v11(db):
    row = db.execute("SELECT models FROM col").fetchone()
    models = json.loads(row[0]) if row and row[0] else {}
    out = {}
    for mid, m in models.items():
        flds = sorted(m.get("flds", []), key=lambda f: f.get("ord", 0))
        tmpls = sorted(m.get("tmpls", []), key=lambda t: t.get("ord", 0))
        out[int(mid)] = {
            "name": m.get("name", "Note"),
            "kind": int(m.get("type", 0)),
            "css": m.get("css", ""),
            "fields": [f["name"] for f in flds],
            "templates": [{"name": t.get("name", ""), "qfmt": t.get("qfmt", ""),
                           "afmt": t.get("afmt", "")} for t in tmpls],
        }
    return out


def _read_notetypes_v18(db):
    out = {}
    for ntid, name, config in db.execute("SELECT id, name, config FROM notetypes"):
        cfg = protobuf.parse(config)
        out[ntid] = {"name": name, "kind": protobuf.get_int(cfg, 1),
                     "css": protobuf.get_str(cfg, 3), "fields": [], "templates": []}
    for ntid, _ord, name in db.execute("SELECT ntid, ord, name FROM fields ORDER BY ntid, ord"):
        if ntid in out:
            out[ntid]["fields"].append(name)
    for ntid, _ord, name, config in db.execute(
            "SELECT ntid, ord, name, config FROM templates ORDER BY ntid, ord"):
        if ntid in out:
            cfg = protobuf.parse(config)
            out[ntid]["templates"].append({"name": name, "qfmt": protobuf.get_str(cfg, 1),
                                           "afmt": protobuf.get_str(cfg, 2)})
    return out


def _read_decks(db, schema18):
    if schema18:
        return {did: name.replace("\x1f", "::") for did, name in db.execute("SELECT id, name FROM decks")}
    row = db.execute("SELECT decks FROM col").fetchone()
    decks = json.loads(row[0]) if row and row[0] else {}
    return {int(k): v.get("name", "") for k, v in decks.items()}


def _common_deck_name(names):
    parts = [n.split("::") for n in names if n]
    if not parts:
        return ""
    prefix = parts[0]
    for p in parts[1:]:
        i = 0
        while i < min(len(prefix), len(p)) and prefix[i] == p[i]:
            i += 1
        prefix = prefix[:i]
    return "::".join(prefix)


def read_package(path, media_dir, fallback_name="Imported deck"):
    """Parse an .apkg and copy its media into media_dir.

    Returns a dict with name, notetypes, notes, cards.
    """
    try:
        zf = zipfile.ZipFile(path)
    except zipfile.BadZipFile:
        raise ImportError_("That file isn't a valid .apkg (zip) archive.")

    tmpdir = tempfile.mkdtemp(prefix="apkg-")
    try:
        with zf:
            version = _package_version(zf)
            db_path = _extract_collection(zf, version, tmpdir)

            os.makedirs(media_dir, exist_ok=True)
            members = set(zf.namelist())
            media_count = 0
            for member, name in _media_manifest(zf, version):
                name = _safe_media_name(name)
                if not name or member not in members:
                    continue
                with zf.open(member) as src, open(os.path.join(media_dir, name), "wb") as dst:
                    if version >= 3:
                        _zstd_copy(src, dst)
                    else:
                        shutil.copyfileobj(src, dst)
                media_count += 1

        db = sqlite3.connect(db_path)
        try:
            tables = {r[0] for r in db.execute("SELECT name FROM sqlite_master WHERE type='table'")}
            schema18 = "notetypes" in tables
            notetypes = _read_notetypes_v18(db) if schema18 else _read_notetypes_v11(db)
            decks = _read_decks(db, schema18)

            notes = {}
            for nid, mid, flds, tags in db.execute("SELECT id, mid, flds, tags FROM notes"):
                if mid in notetypes:
                    notes[nid] = {"ntid": mid, "fields": flds.split("\x1f"), "tags": tags.strip()}

            cards = []
            for nid, did, odid, ord_ in db.execute(
                    "SELECT nid, did, odid, ord FROM cards ORDER BY nid, ord"):
                if nid in notes:
                    cards.append({"nid": nid, "ord": ord_, "deck": decks.get(odid or did, "")})
        except sqlite3.DatabaseError as e:
            raise ImportError_(f"Couldn't read the Anki collection: {e}")
        finally:
            db.close()
    finally:
        shutil.rmtree(tmpdir, ignore_errors=True)

    if not cards:
        stub = any("update to the latest" in "".join(n["fields"]).lower() for n in notes.values())
        raise ImportError_(
            "This package was exported in a format this importer couldn't read."
            if stub else "No cards found in this deck.")

    name = _common_deck_name({c["deck"] for c in cards})
    if not name or name == "Default":
        name = fallback_name
    return {"name": name, "notetypes": notetypes, "notes": notes, "cards": cards,
            "media_count": media_count}
