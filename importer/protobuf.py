"""Minimal protobuf wire-format reader.

Modern Anki packages store note type / template config and the media
manifest as protobuf blobs. We only need a handful of scalar/string fields,
so a tiny decoder avoids a protobuf dependency.
"""


def _varint(buf, i):
    result = shift = 0
    while True:
        b = buf[i]
        i += 1
        result |= (b & 0x7F) << shift
        if not b & 0x80:
            return result, i
        shift += 7


def parse(buf):
    """Return {field_number: [values]}; length-delimited values are bytes."""
    out = {}
    i, n = 0, len(buf or b"")
    while i < n:
        key, i = _varint(buf, i)
        field, wire = key >> 3, key & 7
        if wire == 0:
            val, i = _varint(buf, i)
        elif wire == 1:
            val, i = buf[i:i + 8], i + 8
        elif wire == 2:
            length, i = _varint(buf, i)
            val, i = bytes(buf[i:i + length]), i + length
        elif wire == 5:
            val, i = buf[i:i + 4], i + 4
        else:
            raise ValueError(f"unsupported protobuf wire type {wire}")
        out.setdefault(field, []).append(val)
    return out


def get_str(msg, field, default=""):
    vals = msg.get(field)
    return vals[0].decode("utf-8", "replace") if vals else default


def get_int(msg, field, default=0):
    vals = msg.get(field)
    return vals[0] if vals and isinstance(vals[0], int) else default
