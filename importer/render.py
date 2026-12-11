"""Render Anki card templates (Anki's Mustache-like syntax) to HTML.

Handles {{Field}}, {{#Field}}/{{^Field}} sections, {{FrontSide}}, special
fields (Tags, Deck, Subdeck, Card, Type), filters (text, cloze, hint, type,
furigana, kana, kanji, tts), cloze deletions (including nested and hints),
[sound:...] tags and Anki's [latex]/[$]/[$$] markers (converted for MathJax).
"""

import html
import re
from functools import lru_cache

_TAG = re.compile(r"\{\{(.*?)\}\}", re.S)
_EMPTY_FIELD = re.compile(r"^(?:\s|&nbsp;|</?(?:br|div)\s*/?>)*$", re.I)
_HTML_TAG = re.compile(r"<[^>]*>", re.S)
_CLOZE_TOKEN = re.compile(r"\{\{c(\d+)::|\}\}")
_CLOZE_COND = re.compile(r"^c(\d+)$")
_SOUND = re.compile(r"\[sound:(.+?)\]")
_FURIGANA = re.compile(r" ?([^ >]+?)\[(.+?)\]")


# ---------------------------------------------------------------- templates

@lru_cache(maxsize=512)
def _parse_template(src):
    """Parse into nested nodes: str | ("var", tag) | ("sec", name, inverted, children)."""
    root = []
    stack = [(None, root)]
    pos = 0
    for m in _TAG.finditer(src):
        if m.start() > pos:
            stack[-1][1].append(src[pos:m.start()])
        pos = m.end()
        tag = m.group(1).strip()
        if tag[:1] in "#^" and len(tag) > 1:
            children = []
            stack[-1][1].append(("sec", tag[1:].strip(), tag[0] == "^", children))
            stack.append((tag[1:].strip(), children))
        elif tag[:1] == "/":
            if len(stack) > 1:
                stack.pop()
            # stray closing tags are dropped, like Anki does
        else:
            stack[-1][1].append(("var", tag))
    if pos < len(src):
        stack[-1][1].append(src[pos:])
    return root


def field_is_empty(text):
    return not text or bool(_EMPTY_FIELD.match(text))


def strip_html(text):
    return _HTML_TAG.sub("", text or "")


class _Ctx:
    def __init__(self, fields, cloze_ord, answer, front_side=""):
        self.fields = fields
        self.cloze_ord = cloze_ord
        self.answer = answer
        self.front_side = front_side

    def lookup(self, name):
        if name == "FrontSide":
            return self.front_side if self.answer else ""
        return self.fields.get(name)

    def section_true(self, name):
        val = self.lookup(name)
        if val is None:
            m = _CLOZE_COND.match(name)
            return bool(m and self.cloze_ord == int(m.group(1)))
        return not field_is_empty(val)


def _render_nodes(nodes, ctx):
    out = []
    for node in nodes:
        if isinstance(node, str):
            out.append(node)
        elif node[0] == "var":
            out.append(_render_var(node[1], ctx))
        else:
            _, name, inverted, children = node
            if ctx.section_true(name) != inverted:
                out.append(_render_nodes(children, ctx))
    return "".join(out)


def _render_var(tag, ctx):
    parts = [p.strip() for p in tag.split(":")]
    name, filters = parts[-1], parts[:-1]
    value = ctx.lookup(name)
    if value is None:
        return ""
    for flt in reversed(filters):
        value = _apply_filter(flt, value, name, ctx)
    return value


def _apply_filter(flt, value, field_name, ctx):
    if flt == "text":
        return strip_html(value)
    if flt in ("cloze", "cloze-only"):
        return render_cloze(value, ctx.cloze_ord, ctx.answer) if ctx.cloze_ord else value
    if flt == "type" or flt.startswith("type"):
        return ""
    if flt == "hint":
        if field_is_empty(value):
            return ""
        label = html.escape(field_name)
        return ('<a class="hint" href="#" onclick="this.style.display=\'none\';'
                'this.nextElementSibling.style.display=\'block\';return false;">'
                f'Show {label}</a><div class="hint" style="display:none">{value}</div>')
    if flt == "kanji":
        return _FURIGANA.sub(r"\1", value)
    if flt == "kana":
        return _FURIGANA.sub(r"\2", value)
    if flt == "furigana":
        return _FURIGANA.sub(r"<ruby><rb>\1</rb><rt>\2</rt></ruby>", value)
    # tts and unknown filters: pass the value through unchanged
    return value


# -------------------------------------------------------------------- cloze

def _parse_cloze(text):
    root = []
    stack = [root]
    pos = 0
    for m in _CLOZE_TOKEN.finditer(text):
        if m.start() > pos:
            stack[-1].append(text[pos:m.start()])
        pos = m.end()
        if m.group(1):
            node = {"ord": int(m.group(1)), "children": []}
            stack[-1].append(node)
            stack.append(node["children"])
        elif len(stack) > 1:
            stack.pop()
        else:
            stack[-1].append("}}")
    if pos < len(text):
        stack[-1].append(text[pos:])
    return root


def _split_hint(children):
    for i in range(len(children) - 1, -1, -1):
        child = children[i]
        if isinstance(child, str):
            if "::" in child:
                body, hint = child.split("::", 1)
                return children[:i] + [body], hint
            break
    return children, None


def _cloze_plain(nodes):
    out = []
    for n in nodes:
        if isinstance(n, str):
            out.append(n)
        else:
            out.append(_cloze_plain(_split_hint(n["children"])[0]))
    return "".join(out)


def _render_cloze_nodes(nodes, active, answer):
    out = []
    for n in nodes:
        if isinstance(n, str):
            out.append(n)
            continue
        children, hint = _split_hint(n["children"])
        ordn = n["ord"]
        if ordn == active:
            if answer:
                inner = _render_cloze_nodes(children, active, answer)
                out.append(f'<span class="cloze" data-ordinal="{ordn}">{inner}</span>')
            else:
                shown = f"[{hint}]" if hint else "[...]"
                data = html.escape(_cloze_plain(children), quote=True)
                out.append(f'<span class="cloze" data-cloze="{data}" data-ordinal="{ordn}">{shown}</span>')
        else:
            inner = _render_cloze_nodes(children, active, answer)
            out.append(f'<span class="cloze-inactive" data-ordinal="{ordn}">{inner}</span>')
    return "".join(out)


def render_cloze(text, active, answer):
    return _render_cloze_nodes(_parse_cloze(text), active, answer)


def cloze_numbers(text):
    return {int(n) for n in re.findall(r"\{\{c(\d+)::", text or "")}


# ------------------------------------------------------------ post-process

def _latex_to_mathjax(text):
    text = re.sub(r"\[\$\$\](.+?)\[/\$\$\]", r"\\[\1\\]", text, flags=re.S)
    text = re.sub(r"\[\$\](.+?)\[/\$\]", r"\\(\1\\)", text, flags=re.S)

    def latex_block(m):
        body = re.sub(r"<br\s*/?>", " ", m.group(1), flags=re.I)
        if "$" in body:
            body = re.sub(r"\$\$(.+?)\$\$", r"\\[\1\\]", body, flags=re.S)
            return re.sub(r"\$(.+?)\$", r"\\(\1\\)", body, flags=re.S)
        return "\\[" + body + "\\]"

    return re.sub(r"\[latex\](.+?)\[/latex\]", latex_block, text, flags=re.S | re.I)


def _sound_tags(text):
    def repl(m):
        src = html.escape(html.unescape(m.group(1)), quote=True)
        return f'<audio class="anki-sound" controls preload="none" src="{src}"></audio>'
    return _SOUND.sub(repl, text)


def postprocess(text):
    return _sound_tags(_latex_to_mathjax(text))


# --------------------------------------------------------------------- card

def render_card(notetype, note_fields, tags, ord_, deck_name):
    """Return (question_html, answer_html) for one card."""
    names = notetype["fields"]
    values = list(note_fields) + [""] * (len(names) - len(note_fields))
    fields = dict(zip(names, values))

    is_cloze = notetype["kind"] == 1
    templates = notetype["templates"]
    if not templates:
        return "", ""
    tmpl = templates[0] if is_cloze else templates[min(ord_, len(templates) - 1)]

    fields.update({
        "Tags": html.escape(tags or ""),
        "Type": html.escape(notetype["name"]),
        "Deck": html.escape(deck_name or ""),
        "Subdeck": html.escape((deck_name or "").split("::")[-1]),
        "Card": html.escape(tmpl["name"]),
        "CardFlag": "",
    })
    cloze_ord = ord_ + 1 if is_cloze else None

    q = _render_nodes(_parse_template(tmpl["qfmt"]), _Ctx(fields, cloze_ord, False))
    a = _render_nodes(_parse_template(tmpl["afmt"]), _Ctx(fields, cloze_ord, True, q))
    return postprocess(q), postprocess(a)
