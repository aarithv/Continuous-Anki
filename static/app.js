"use strict";

/* =====================================================================
   Continuous Anki — frontend (vanilla JS, no build step)
   ===================================================================== */

const $ = (sel) => document.querySelector(sel);

const store = {
  get(key, fallback) {
    try { const v = localStorage.getItem(key); return v == null ? fallback : JSON.parse(v); }
    catch (e) { return fallback; }
  },
  set(key, value) { try { localStorage.setItem(key, JSON.stringify(value)); } catch (e) {} },
};

const ICONS = {
  sun: '<svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4"/></svg>',
  moon: '<svg viewBox="0 0 24 24"><path d="M21 12.8A9 9 0 1 1 11.2 3a7 7 0 0 0 9.8 9.8z"/></svg>',
  auto: '<svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="9"/><path d="M12 3v18" /><path d="M12 3a9 9 0 0 1 0 18z" fill="currentColor"/></svg>',
  pencil: '<svg viewBox="0 0 24 24"><path d="M12 20h9M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4z"/></svg>',
  trash: '<svg viewBox="0 0 24 24"><path d="M3 6h18M8 6V4h8v2M19 6l-1 14H6L5 6"/></svg>',
};

function escapeHtml(s) {
  return String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
}

let toastTimer;
function toast(msg, isError = false) {
  const el = $("#toast");
  el.textContent = msg;
  el.classList.toggle("error", isError);
  el.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { el.hidden = true; }, isError ? 6000 : 2600);
}

/* --------------------------------------------------------------- theme */

const darkQuery = window.matchMedia("(prefers-color-scheme: dark)");

// Theme is stored as a raw string so the inline <head> script can read it.
function themeSetting() {
  try { const t = localStorage.getItem("theme"); return t === "light" || t === "dark" ? t : "auto"; }
  catch (e) { return "auto"; }
}
function isDark() {
  const t = themeSetting();
  return t === "dark" || (t === "auto" && darkQuery.matches);
}
function applyTheme() {
  const t = themeSetting();
  if (t === "auto") delete document.documentElement.dataset.theme;
  else document.documentElement.dataset.theme = t;
  const label = { auto: "Theme: system", light: "Theme: light", dark: "Theme: dark" }[t];
  document.querySelectorAll(".theme-toggle").forEach((b) => {
    b.innerHTML = ICONS[t === "auto" ? "auto" : t === "dark" ? "moon" : "sun"];
    b.title = label + " (click to change)";
    b.setAttribute("aria-label", label);
  });
  if (practice.cards.length && !practice.ended && practice.current()) practice.renderCard();
}
function cycleTheme() {
  const order = ["auto", "light", "dark"];
  const next = order[(order.indexOf(themeSetting()) + 1) % order.length];
  try { localStorage.setItem("theme", next); } catch (e) {}
  applyTheme();
}
darkQuery.addEventListener("change", applyTheme);

/* --------------------------------------------------------------- API */

async function api(path, opts = {}) {
  const res = await fetch(path, opts);
  let body = null;
  try { body = await res.json(); } catch (e) {}
  if (!res.ok) throw new Error((body && body.error) || `Request failed (${res.status})`);
  return body;
}

function uploadDeck(file, onProgress) {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    const form = new FormData();
    form.append("file", file);
    xhr.open("POST", "/api/import");
    xhr.upload.onprogress = (e) => { if (e.lengthComputable) onProgress(e.loaded / e.total); };
    xhr.upload.onload = () => onProgress(1, true);
    xhr.onload = () => {
      let body = null;
      try { body = JSON.parse(xhr.responseText); } catch (e) {}
      if (xhr.status >= 200 && xhr.status < 300) resolve(body);
      else reject(new Error((body && body.error) || `Import failed (${xhr.status})`));
    };
    xhr.onerror = () => reject(new Error("Network error while uploading."));
    xhr.send(form);
  });
}

/* =====================================================================
   Deck picker
   ===================================================================== */

const decks = {
  list: [],

  async load() {
    try {
      this.list = await api("/api/decks");
    } catch (e) {
      toast(e.message, true);
      this.list = [];
    }
    this.render();
  },

  render() {
    const ul = $("#deck-list");
    ul.innerHTML = "";
    $("#empty-state").hidden = this.list.length > 0;
    for (const d of this.list) {
      const li = document.createElement("li");
      li.className = "deck";
      li.tabIndex = 0;
      li.dataset.id = d.id;
      const date = new Date(d.imported_at * 1000).toLocaleDateString(undefined, { month: "short", day: "numeric", year: "numeric" });
      const cards = `${d.card_count.toLocaleString()} card${d.card_count === 1 ? "" : "s"}`;
      const learned = d.learned_count || 0, missed = d.missed_count || 0;
      const extras = learned || missed
        ? ` · ${learned.toLocaleString()} learned${missed ? ` · ${missed.toLocaleString()} missed` : ""}`
        : ` · imported ${date}`;
      const pct = (n) => (d.card_count ? (n / d.card_count) * 100 : 0).toFixed(2);
      li.innerHTML = `
        <div class="deck-stack" aria-hidden="true"><span></span><span></span><span></span></div>
        <div class="deck-info">
          <div class="deck-title">${escapeHtml(d.name)}</div>
          <div class="deck-sub">${cards}${extras}</div>
          ${learned || missed ? `<div class="deck-progress" aria-hidden="true"><span class="learned" style="width:${pct(learned)}%"></span><span class="missed" style="width:${pct(missed)}%"></span></div>` : ""}
        </div>
        <div class="deck-actions">
          <button class="icon-btn" type="button" data-act="rename" aria-label="Rename deck" title="Rename">${ICONS.pencil}</button>
          <button class="icon-btn danger" type="button" data-act="delete" aria-label="Delete deck" title="Delete">${ICONS.trash}</button>
        </div>`;
      ul.appendChild(li);
    }
  },

  async remove(id) {
    const d = this.list.find((x) => x.id === id);
    if (!d || !confirm(`Delete “${d.name}”? This removes its cards and media from this app (your .apkg file is untouched).`)) return;
    try {
      await api(`/api/decks/${id}`, { method: "DELETE" });
      store.set(`deck:${id}`, null);
      this.list = this.list.filter((x) => x.id !== id);
      this.render();
      toast("Deck deleted");
    } catch (e) { toast(e.message, true); }
  },

  startRename(li) {
    const id = Number(li.dataset.id);
    const d = this.list.find((x) => x.id === id);
    const title = li.querySelector(".deck-title");
    const input = document.createElement("input");
    input.className = "rename-input";
    input.value = d.name;
    input.setAttribute("aria-label", "Deck name");
    title.replaceWith(input);
    input.focus();
    input.select();
    let done = false;
    const finish = async (save) => {
      if (done) return;
      done = true;
      const name = input.value.trim();
      if (save && name && name !== d.name) {
        try { Object.assign(d, await api(`/api/decks/${id}`, { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ name }) })); }
        catch (e) { toast(e.message, true); }
      }
      this.render();
      const again = document.querySelector(`.deck[data-id="${id}"]`);
      if (again) again.focus();
    };
    input.addEventListener("keydown", (e) => {
      e.stopPropagation();
      if (e.key === "Enter") finish(true);
      if (e.key === "Escape") finish(false);
    });
    input.addEventListener("click", (e) => e.stopPropagation());
    input.addEventListener("blur", () => finish(true));
  },

  async importFiles(files) {
    files = [...files].filter((f) => /\.(apkg|colpkg)$/i.test(f.name));
    if (!files.length) { toast("Please choose an Anki .apkg file.", true); return; }
    const status = $("#import-status");
    const text = $("#import-status-text");
    const bar = $("#import-bar-fill");
    status.hidden = false;
    let last = null;
    for (const [i, file] of files.entries()) {
      const prefix = files.length > 1 ? `(${i + 1}/${files.length}) ` : "";
      text.textContent = `${prefix}Uploading ${file.name}…`;
      bar.style.transform = "scaleX(0)";
      try {
        last = await uploadDeck(file, (p, done) => {
          bar.style.transform = `scaleX(${p})`;
          if (done) text.textContent = `${prefix}Unpacking ${file.name}…`;
        });
        toast(`Imported “${last.name}” — ${last.card_count.toLocaleString()} cards`);
      } catch (e) {
        toast(`${file.name}: ${e.message}`, true);
      }
    }
    status.hidden = true;
    await this.load();
    if (last) {
      const li = document.querySelector(`.deck[data-id="${last.id}"]`);
      if (li) li.focus();
    }
  },
};

$("#deck-list").addEventListener("click", (e) => {
  const li = e.target.closest(".deck");
  if (!li) return;
  const act = e.target.closest("[data-act]");
  if (act) {
    e.stopPropagation();
    if (act.dataset.act === "delete") decks.remove(Number(li.dataset.id));
    if (act.dataset.act === "rename") decks.startRename(li);
    return;
  }
  location.hash = `#/deck/${li.dataset.id}`;
});
$("#deck-list").addEventListener("keydown", (e) => {
  const li = e.target.closest(".deck");
  if (li && e.target === li && (e.key === "Enter" || e.key === " ")) {
    e.preventDefault();
    location.hash = `#/deck/${li.dataset.id}`;
  }
});

const fileInput = $("#file-input");
$("#import-btn").addEventListener("click", () => fileInput.click());
document.querySelector('[data-action="import"]').addEventListener("click", () => fileInput.click());
fileInput.addEventListener("change", () => { decks.importFiles(fileInput.files); fileInput.value = ""; });

// Drag & drop anywhere on the deck picker
let dragDepth = 0;
const hasFiles = (e) => [...(e.dataTransfer?.types || [])].includes("Files");
window.addEventListener("dragenter", (e) => {
  if (!hasFiles(e) || $("#view-decks").hidden) return;
  dragDepth++;
  $("#drop-overlay").hidden = false;
});
window.addEventListener("dragleave", (e) => {
  if (!hasFiles(e)) return;
  if (--dragDepth <= 0) { dragDepth = 0; $("#drop-overlay").hidden = true; }
});
window.addEventListener("dragover", (e) => { if (hasFiles(e)) e.preventDefault(); });
window.addEventListener("drop", (e) => {
  if (!hasFiles(e)) return;
  e.preventDefault();
  dragDepth = 0;
  $("#drop-overlay").hidden = true;
  if (!$("#view-decks").hidden) decks.importFiles(e.dataTransfer.files);
});

/* =====================================================================
   Card rendering (sandboxed iframes)
   ===================================================================== */

let mathjaxSrc = "/static/vendor/mathjax/tex-svg-full.js";
fetch(mathjaxSrc, { method: "HEAD" }).then((r) => {
  if (!r.ok) mathjaxSrc = "https://cdn.jsdelivr.net/npm/mathjax@3.2.2/es5/tex-svg-full.js";
}).catch(() => {});

// Defaults Anki's own reviewer applies around card HTML. The note type's CSS
// comes after, so it wins wherever it is more specific or equally specific.
const BASE_CARD_CSS = `
html { height: 100%; }
body { margin: 0; padding: 28px 24px; min-height: 100%; box-sizing: border-box; overflow-wrap: break-word; }
body.card { font-family: arial, sans-serif; font-size: 20px; text-align: center; }
img { max-width: 100%; height: auto; }
audio.anki-sound { height: 36px; max-width: 100%; vertical-align: middle; margin: 4px 0; }
mjx-container[display="true"] { overflow-x: auto; overflow-y: hidden; }
.card.nightMode { background-color: #1c1d21; color: #ecebe8; }
.nightMode a { color: #8fc9ff; }
:root.night-mode { color-scheme: dark; }
`;

// Forwards clicks, keys and swipes to the parent page: events inside an
// iframe never reach the parent document on their own.
const BRIDGE_JS = `(function () {
  var post = function (m) { m.__ankiBridge = 1; parent.postMessage(m, "*"); };
  var interactive = "a,button,input,textarea,select,audio,video,label,summary,details,[onclick]";
  document.addEventListener("click", function (e) {
    if (e.target.closest && e.target.closest(interactive)) return;
    var sel = window.getSelection && window.getSelection();
    if (sel && String(sel).length) return;
    post({ type: "click" });
  });
  document.addEventListener("keydown", function (e) {
    if (e.target.closest && e.target.closest("input,textarea,select,[contenteditable]")) return;
    if (e.metaKey || e.ctrlKey || e.altKey) return;
    post({ type: "key", key: e.key });
    if (e.key === " " || e.key === "ArrowLeft" || e.key === "ArrowRight") e.preventDefault();
  }, true);
  var sx = 0, sy = 0, st = 0;
  document.addEventListener("touchstart", function (e) {
    var t = e.changedTouches[0]; sx = t.clientX; sy = t.clientY; st = Date.now();
  }, { passive: true });
  document.addEventListener("touchend", function (e) {
    var t = e.changedTouches[0];
    post({ type: "swipe", dx: t.clientX - sx, dy: t.clientY - sy, dt: Date.now() - st });
  }, { passive: true });
  window.addEventListener("message", function (e) {
    if (e.data === "scroll-to-answer") {
      var hr = document.getElementById("answer");
      if (hr && document.documentElement.scrollHeight > window.innerHeight) hr.scrollIntoView({ block: "start" });
    }
  });
})();`;

const MATH_RE = /\\\(|\\\[/;

function cardDocument(html, css, ord, deckId) {
  const night = isDark();
  const math = MATH_RE.test(html)
    ? `<script>window.MathJax = { tex: { inlineMath: [["\\\\(", "\\\\)"]], displayMath: [["\\\\[", "\\\\]"]], processEscapes: false }, svg: { fontCache: "global" }, startup: { typeset: true } };</script>
       <script async src="${new URL(mathjaxSrc, location.href).href}"></script>`
    : "";
  const base = `${location.origin}/media/${deckId}/`;
  return `<!doctype html>
<html class="${night ? "night-mode" : ""}">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<base href="${base}" target="_blank">
<style>${BASE_CARD_CSS}</style>
<style>${css || ""}</style>
${math}
<script>${BRIDGE_JS}</script>
</head>
<body class="card card${ord + 1}${night ? " nightMode night_mode" : ""}"><div id="qa">${html}</div></body>
</html>`;
}

/* Fresh iframes are built for every card instead of re-navigating the
   same ones. Re-assigning srcdoc adds browser-history entries (so Back
   steps through cards) and, in Chrome, sandboxed iframes are out-of-process
   frames: one that loaded while the practice view was display:none can stay
   blank and never receive clicks. Setting srcdoc before insertion makes it
   the frame's initial load, which creates no history entry. */
function makeFace(side, doc) {
  const f = document.createElement("iframe");
  f.className = `face face-${side}`;
  f.id = `face-${side}`;
  f.title = side === "front" ? "Card front" : "Card back";
  f.setAttribute("sandbox", "allow-scripts allow-popups");
  f.srcdoc = doc;
  return f;
}
function setFaces(frontDoc, backDoc) {
  const c3d = $("#card3d");
  c3d.querySelectorAll("iframe.face").forEach((f) => f.remove());
  if (frontDoc == null) return;
  c3d.append(makeFace("front", frontDoc), makeFace("back", backDoc));
}

/* =====================================================================
   Practice mode
   ===================================================================== */

const MODES = {
  learn: { label: "To learn", test: (c) => c.status !== "right" },
  missed: { label: "Missed", test: (c) => c.status === "wrong" },
  all: { label: "All", test: () => true },
};

const practice = {
  deck: null,
  cards: [],
  notetypes: {},
  mode: "learn",    // which cards this session draws from (see MODES)
  queue: [],        // indices into cards, fixed for the session
  order: [],        // queue in display order (shuffled or not)
  pos: 0,
  flipped: false,
  shuffle: false,
  ended: false,
  session: new Map(), // card id -> "right" | "wrong" graded this session
  loadToken: 0,

  async open(deckId) {
    const token = ++this.loadToken;
    this.cards = [];
    $("#practice-deck-name").textContent = "Loading…";
    $("#practice-counter").textContent = "";
    $("#card-meta").textContent = "";
    $("#end-screen").hidden = true;
    setFaces(null);
    let data;
    try {
      data = await api(`/api/decks/${deckId}`);
    } catch (e) {
      toast(e.message, true);
      location.hash = "#/";
      return;
    }
    if (token !== this.loadToken) return;
    this.deck = data.deck;
    this.cards = data.cards;
    this.notetypes = data.notetypes;
    document.title = `${this.deck.name} · Continuous Anki`;
    $("#practice-deck-name").textContent = this.deck.name;
    if (!this.cards.length) {
      $("#practice-counter").textContent = "This deck has no cards";
      return;
    }
    this.restoreState();
    this.show();
  },

  /* ---------- session building & persistence ---------- */
  stateKey() { return `deck:${this.deck.id}`; },

  buildQueue() {
    const test = MODES[this.mode].test;
    this.queue = this.cards.flatMap((c, i) => (test(c) ? [i] : []));
  },

  // Start a fresh pass over the current mode's cards.
  newSession() {
    this.buildQueue();
    this.order = this.shuffle ? shuffled([...this.queue]) : [...this.queue];
    this.pos = 0;
    this.ended = false;
    this.session = new Map();
  },

  restoreState() {
    const s = store.get(this.stateKey(), null) || {};
    this.mode = MODES[s.mode] ? s.mode : "learn";
    this.shuffle = !!s.shuffle;
    this.newSession();
    // Resume where we left off: keep the saved shuffle order and current card
    // when they still apply (cards learned since then drop out of the queue).
    const byId = new Map(this.cards.map((c, i) => [c.id, i]));
    const inQueue = new Set(this.queue);
    if (this.shuffle && Array.isArray(s.orderIds)) {
      const kept = s.orderIds.map((id) => byId.get(id)).filter((i) => i !== undefined && inQueue.has(i));
      const keptSet = new Set(kept);
      this.order = [...kept, ...shuffled(this.queue.filter((i) => !keptSet.has(i)))];
    }
    const cur = this.order.indexOf(byId.get(s.currentId));
    this.pos = cur >= 0 ? cur : 0;
  },

  saveState() {
    if (!this.deck) return;
    const cur = this.current();
    store.set(this.stateKey(), {
      mode: this.mode,
      shuffle: this.shuffle,
      currentId: cur ? cur.id : null,
      orderIds: this.shuffle ? this.order.map((i) => this.cards[i].id) : null,
    });
  },

  current() { return this.cards[this.order[this.pos]]; },

  counts() {
    let learned = 0, missed = 0;
    for (const c of this.cards) {
      if (c.status === "right") learned++;
      else if (c.status === "wrong") missed++;
    }
    return { learned, missed, toLearn: this.cards.length - learned, all: this.cards.length };
  },

  /* ---------- rendering ---------- */
  show(direction) {
    if (!this.order.length) { this.ended = true; this.showEnd(); return; }
    if (this.ended) { this.showEnd(); return; }
    this.renderCard(direction);
  },

  renderCard(direction) {
    const card = this.current();
    if (!card) { this.show(); return; }
    const css = (this.notetypes[card.notetype] || {}).css;
    const c3d = $("#card3d");
    // Jump back to the front face without animating the flip.
    c3d.classList.add("no-anim");
    this.flipped = false;
    setFaces(cardDocument(card.q, css, card.ord, this.deck.id), cardDocument(card.a, css, card.ord, this.deck.id));
    this.applyFlip();
    void c3d.offsetWidth;
    c3d.classList.remove("no-anim");

    const shell = $("#card-shell");
    shell.classList.remove("enter-next", "enter-prev");
    if (direction) { void shell.offsetWidth; shell.classList.add(direction > 0 ? "enter-next" : "enter-prev"); }

    $("#end-screen").hidden = true;
    this.renderMeta();
    this.updateChrome();
    this.saveState();
  },

  renderMeta() {
    const card = this.current();
    const el = $("#card-meta");
    el.innerHTML = "";
    if (!card || this.ended) return;
    const graded = this.session.get(card.id);
    const status = graded || card.status;
    const pill = document.createElement("span");
    pill.className = `status-pill status-${status || "new"}`;
    if (graded) pill.textContent = graded === "right" ? "Got it" : "Missed";
    else if (status === "right") pill.textContent = "Learned";
    else if (status === "wrong") pill.textContent = card.wrong_count > 1 ? `Missed ${card.wrong_count}×` : "Missed before";
    else pill.textContent = "New";
    el.appendChild(pill);
    const nt = this.notetypes[card.notetype];
    const meta = [card.subdeck && card.subdeck !== this.deck.name ? card.subdeck.split("::").slice(-1)[0] : "", nt && nt.name].filter(Boolean);
    if (meta.length) el.append(" " + meta.join(" · "));
  },

  updateChrome() {
    const n = this.order.length;
    const shown = this.ended ? n : Math.min(this.pos + 1, n);
    const label = MODES[this.mode].label.toLowerCase();
    $("#practice-counter").textContent = n
      ? `${shown.toLocaleString()} / ${n.toLocaleString()} ${this.mode === "all" ? "cards" : label}${this.shuffle ? " · shuffled" : ""}`
      : "";
    $("#progress-fill").style.transform = `scaleX(${n ? shown / n : 1})`;
    const prog = $("#progress");
    prog.setAttribute("aria-valuemax", n);
    prog.setAttribute("aria-valuenow", shown);
    $("#shuffle-btn").setAttribute("aria-pressed", String(this.shuffle));
    $("#prev-btn").disabled = !n || (this.pos === 0 && !this.ended);
    $("#next-btn").disabled = !n || this.ended;

    // Mode switcher with live counts
    const k = this.counts();
    const num = { learn: k.toLearn, missed: k.missed, all: k.all };
    document.querySelectorAll(".mode-btn").forEach((b) => {
      const m = b.dataset.mode;
      b.setAttribute("aria-pressed", String(m === this.mode));
      b.querySelector(".mode-count").textContent = num[m].toLocaleString();
    });
    // Session tally
    let r = 0, w = 0;
    for (const v of this.session.values()) v === "right" ? r++ : w++;
    $("#tally-right").textContent = r;
    $("#tally-wrong").textContent = w;
    $("#tally").hidden = r + w === 0;

    this.updateControls();
  },

  updateControls() {
    const canGrade = this.flipped && !this.ended && !!this.current();
    $("#flip-btn").hidden = canGrade;
    $("#grade-btns").hidden = !canGrade;
    $("#flip-btn").disabled = this.ended || !this.order.length;
    $("#flip-label").textContent = "Show answer";
    if (canGrade) {
      const g = this.session.get(this.current().id);
      $("#grade-wrong").classList.toggle("chosen", g === "wrong");
      $("#grade-right").classList.toggle("chosen", g === "right");
    }
  },

  applyFlip() {
    $("#card3d").classList.toggle("flipped", this.flipped);
    const front = $("#face-front"), back = $("#face-back");
    if (front) front.toggleAttribute("inert", this.flipped);
    if (back) back.toggleAttribute("inert", !this.flipped);
    this.updateControls();
  },

  flip() {
    if (!this.order.length || this.ended) return;
    this.flipped = !this.flipped;
    this.applyFlip();
    if (this.flipped) {
      const back = $("#face-back");
      setTimeout(() => back && back.contentWindow && back.contentWindow.postMessage("scroll-to-answer", "*"), 60);
    }
  },

  showEnd() {
    this.ended = true;
    this.flipped = false;
    setFaces(null);
    const k = this.counts();
    let r = 0, w = 0;
    for (const v of this.session.values()) v === "right" ? r++ : w++;
    const skipped = this.order.length - r - w;
    const title = $("#end-title"), text = $("#end-text"), actions = $("#end-actions");
    actions.innerHTML = "";
    const button = (label, primary, fn) => {
      const b = document.createElement("button");
      b.type = "button";
      b.className = primary ? "btn btn-primary" : "btn";
      b.textContent = label;
      b.addEventListener("click", fn);
      actions.appendChild(b);
      return b;
    };
    const plural = (n, word) => `${n.toLocaleString()} ${word}${n === 1 ? "" : "s"}`;

    if (!this.order.length && !this.session.size) {
      // Nothing to show in this mode at all.
      if (this.mode === "missed") {
        title.textContent = "No missed cards";
        text.textContent = k.toLearn ? `${plural(k.toLearn, "card")} still to learn.` : "You've learned every card in this deck.";
      } else {
        title.textContent = "Deck learned";
        text.textContent = `You've gotten all ${plural(k.all, "card")} right.`;
      }
    } else {
      title.textContent = k.toLearn === 0 ? "Deck learned" : "Session complete";
      const parts = [];
      if (r) parts.push(`${r.toLocaleString()} right`);
      if (w) parts.push(`${w.toLocaleString()} missed`);
      if (skipped) parts.push(`${skipped.toLocaleString()} not graded`);
      text.textContent = (parts.length ? parts.join(" · ") + ". " : "")
        + (k.toLearn ? `${plural(k.toLearn, "card")} left to learn.` : `All ${plural(k.all, "card")} learned.`);
    }

    if (k.missed && this.mode !== "missed") button(`Practice missed (${k.missed.toLocaleString()})`, true, () => this.setMode("missed"));
    if (k.toLearn && (this.mode !== "learn" || this.session.size)) button(`Practice to learn (${k.toLearn.toLocaleString()})`, !k.missed || this.mode === "missed", () => this.setMode("learn"));
    if (this.mode === "missed" && k.missed && this.session.size) button(`Again (${k.missed.toLocaleString()})`, true, () => this.restart());
    if (this.mode === "all" && this.session.size) button("Start over", false, () => this.restart());
    if (this.mode !== "all") button("Browse all cards", !actions.children.length, () => this.setMode("all"));
    if (k.learned || k.missed) button("Reset progress", false, () => this.resetProgress());

    $("#end-screen").hidden = false;
    $("#card-meta").innerHTML = "";
    this.updateChrome();
    this.saveState();
  },

  /* ---------- grading ---------- */
  async grade(result) {
    const card = this.current();
    if (!card || this.ended) return;
    const prev = this.session.get(card.id) || null;
    if (prev !== result) {
      const before = { status: card.status, right: card.right_count, wrong: card.wrong_count };
      card.status = result;
      if (result === "right") card.right_count++; else card.wrong_count++;
      this.session.set(card.id, result);
      api(`/api/cards/${card.id}/grade`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ result, replaces: prev }),
      }).catch((e) => {
        Object.assign(card, { status: before.status, right_count: before.right, wrong_count: before.wrong });
        if (prev) this.session.set(card.id, prev); else this.session.delete(card.id);
        this.updateChrome();
        toast(`Couldn't save result: ${e.message}`, true);
      });
    }
    this.next();
  },

  /* ---------- navigation ---------- */
  next() {
    if (!this.order.length || this.ended) return;
    if (this.pos >= this.order.length - 1) { this.showEnd(); return; }
    this.pos++;
    this.renderCard(1);
  },

  prev() {
    if (!this.order.length) return;
    if (this.ended) { this.ended = false; this.renderCard(-1); return; }
    if (this.pos === 0) return;
    this.pos--;
    this.renderCard(-1);
  },

  goTo(pos) {
    if (!this.order.length) return;
    pos = Math.min(Math.max(pos, 0), this.order.length - 1);
    const dir = Math.sign(pos - this.pos);
    this.ended = false;
    this.pos = pos;
    this.renderCard(dir || undefined);
  },

  // New pass in the current mode: re-filters, so cards you've since gotten
  // right drop out of "To learn".
  restart(reshuffle = false) {
    if (!this.cards.length) return;
    if (reshuffle) this.shuffle = true;
    this.newSession();
    this.show(1);
    if (reshuffle) toast("Shuffled");
  },

  setMode(mode) {
    if (!MODES[mode] || !this.cards.length) return;
    this.mode = mode;
    this.newSession();
    this.show(1);
  },

  async resetProgress() {
    if (!confirm(`Reset progress for “${this.deck.name}”? All cards go back to unlearned.`)) return;
    try {
      await api(`/api/decks/${this.deck.id}/progress`, { method: "DELETE" });
    } catch (e) { toast(e.message, true); return; }
    for (const c of this.cards) { c.status = null; c.right_count = 0; c.wrong_count = 0; }
    this.mode = "learn";
    this.newSession();
    this.show(1);
    toast("Progress reset");
  },

  toggleShuffle() {
    if (!this.order.length) return;
    const currentIdx = this.ended ? undefined : this.order[this.pos];
    this.shuffle = !this.shuffle;
    if (this.shuffle) {
      // Keep the current card in front, shuffle everything else behind it.
      const rest = shuffled(this.queue.filter((i) => i !== currentIdx));
      this.order = currentIdx === undefined ? rest : [currentIdx, ...rest];
      this.pos = 0;
    } else {
      this.order = [...this.queue];
      this.pos = Math.max(0, this.order.indexOf(currentIdx));
    }
    if (this.ended) { this.ended = false; this.renderCard(); }
    else { this.updateChrome(); this.saveState(); }
    toast(this.shuffle ? "Shuffle on" : "Shuffle off — original order");
  },
};

function shuffled(arr) {
  for (let i = arr.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [arr[i], arr[j]] = [arr[j], arr[i]];
  }
  return arr;
}

$("#flip-btn").addEventListener("click", () => practice.flip());
$("#grade-wrong").addEventListener("click", () => practice.grade("wrong"));
$("#grade-right").addEventListener("click", () => practice.grade("right"));
$("#next-btn").addEventListener("click", () => practice.next());
$("#prev-btn").addEventListener("click", () => practice.prev());
$("#shuffle-btn").addEventListener("click", () => practice.toggleShuffle());
$("#restart-btn").addEventListener("click", () => practice.restart());
document.querySelectorAll(".mode-btn").forEach((b) => b.addEventListener("click", () => practice.setMode(b.dataset.mode)));
document.querySelectorAll(".theme-toggle").forEach((b) => b.addEventListener("click", cycleTheme));

$("#progress").addEventListener("click", (e) => {
  const el = e.currentTarget;
  const rect = el.getBoundingClientRect();
  const pad = 16;
  const frac = (e.clientX - rect.left - pad) / (rect.width - pad * 2);
  practice.goTo(Math.round(frac * (practice.order.length - 1)));
});

/* ---------- input: keyboard, clicks and swipes (parent + iframes) ---------- */

function handleKey(key) {
  if ($("#view-practice").hidden) return false;
  switch (key) {
    case " ": case "Enter": case "f": practice.flip(); return true;
    case "ArrowRight": case "l": practice.next(); return true;
    case "ArrowLeft": case "h": practice.prev(); return true;
    case "1": practice.grade("wrong"); return true;
    case "2": practice.grade("right"); return true;
    case "s": case "S": practice.toggleShuffle(); return true;
    case "r": case "R": practice.restart(); return true;
    case "Escape": location.hash = "#/"; return true;
  }
  return false;
}

document.addEventListener("keydown", (e) => {
  if (e.metaKey || e.ctrlKey || e.altKey) return;
  if (e.target.closest("input, textarea, select, [contenteditable]")) return;
  // Let Enter/Space activate focused buttons normally (except the flip button itself).
  const onButton = e.target.closest("button, a");
  if ((e.key === "Enter" || e.key === " ") && onButton && onButton.id !== "flip-btn") return;
  if (handleKey(e.key)) e.preventDefault();
});

function handleSwipe(dx, dy, dt) {
  if (dt > 800 || Math.abs(dx) < 50 || Math.abs(dx) < Math.abs(dy) * 1.5) return false;
  if (dx < 0) practice.next(); else practice.prev();
  return true;
}

window.addEventListener("message", (e) => {
  const fromCard = [...document.querySelectorAll("#card3d iframe.face")].some((f) => e.source === f.contentWindow);
  if (!fromCard || !e.data || !e.data.__ankiBridge) return;
  if (e.data.type === "click") practice.flip();
  else if (e.data.type === "key") handleKey(e.data.key);
  else if (e.data.type === "swipe") handleSwipe(e.data.dx, e.data.dy, e.data.dt);
});

// Swipes that start on the stage outside the card iframe
(() => {
  let sx = 0, sy = 0, st = 0;
  const stage = $("#stage");
  stage.addEventListener("touchstart", (e) => { const t = e.changedTouches[0]; sx = t.clientX; sy = t.clientY; st = Date.now(); }, { passive: true });
  stage.addEventListener("touchend", (e) => { const t = e.changedTouches[0]; handleSwipe(t.clientX - sx, t.clientY - sy, Date.now() - st); }, { passive: true });
})();

/* =====================================================================
   Routing
   ===================================================================== */

function route() {
  const m = location.hash.match(/^#\/deck\/(\d+)/);
  $("#view-decks").hidden = !!m;
  $("#view-practice").hidden = !m;
  if (m) {
    practice.open(Number(m[1]));
  } else {
    practice.loadToken++;
    practice.cards = [];
    practice.deck = null;
    setFaces(null);
    document.title = "Continuous Anki";
    decks.load();
  }
}

window.addEventListener("hashchange", route);
applyTheme();
route();
