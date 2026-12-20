"use strict";
const app = document.getElementById("app");
// Static mode (GitHub Pages etc.): no server, so no admin features.
const STATIC = document.body.hasAttribute("data-static");
if (STATIC) document.getElementById("admin-link").remove();
let data = null;
const token = () => localStorage.getItem("adminToken") || "";
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const driveUrl = (id) => `https://drive.google.com/file/d/${encodeURIComponent(id)}/view`;

// ---------- Passcode lock ----------
// A locked page ships public.json (banner, activity and face tiles, counts) in the clear and
// everything else encrypted: data.enc (photo list + Drive links) and t/<h>.bin (thumbnails).
// The key comes from the passcode (PBKDF2-SHA256 -> AES-GCM) and is remembered on this device.
let LOCKED = false, KEY = null, PUBLIC = null;
const KEY_STORE = "photoOrganiserKey:" + location.pathname;
const b64 = (s) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));
const unb64 = (buf) => btoa(String.fromCharCode(...new Uint8Array(buf)));
async function deriveKey(passcode, lockInfo) {
  const base = await crypto.subtle.importKey("raw", new TextEncoder().encode(passcode.trim().toLowerCase()), "PBKDF2", false, ["deriveKey"]);
  return crypto.subtle.deriveKey({ name: "PBKDF2", hash: "SHA-256", salt: b64(lockInfo.salt), iterations: lockInfo.iter },
    base, { name: "AES-GCM", length: 256 }, true, ["decrypt"]);
}
const decrypt = (key, buf) => crypto.subtle.decrypt({ name: "AES-GCM", iv: buf.slice(0, 12) }, key, buf.slice(12));
async function unlockWith(key) {  // throws on a wrong key
  const buf = await fetch("data/data.enc", { cache: "no-cache" }).then((r) => r.arrayBuffer());
  const full = JSON.parse(new TextDecoder().decode(await decrypt(key, buf)));
  full.lock = PUBLIC.lock;
  KEY = key; LOCKED = false; data = full; prepData();
}
async function tryPasscode(passcode) {
  const key = await deriveKey(passcode, PUBLIC.lock);
  await unlockWith(key);
  localStorage.setItem(KEY_STORE, JSON.stringify({ salt: PUBLIC.lock.salt, k: unb64(await crypto.subtle.exportKey("raw", key)) }));
}
async function trySavedKey() {
  try {
    const s = JSON.parse(localStorage.getItem(KEY_STORE) || "null");
    if (!s || s.salt !== PUBLIC.lock.salt) return;
    await unlockWith(await crypto.subtle.importKey("raw", b64(s.k), "AES-GCM", false, ["decrypt"]));
  } catch { localStorage.removeItem(KEY_STORE); }
}

// Thumbnails: plain files on an open page; on a locked page, public ones in the clear and the
// rest decrypted when they scroll near the screen.
const BLANK = "data:image/gif;base64,R0lGODlhAQABAAAAACH5BAEKAAEALAAAAAABAAEAAAICTAEAOw==";
const thumbName = (fid) => data.files[fid]?.t || data.th?.[fid] || fid;
let pubSet = null;
function tsrc(fid) {
  if (!data.lock) return `${tsrc(fid)}`;
  const h = thumbName(fid);
  if ((pubSet ||= new Set(data.pub || [])).has(h)) return `src="data/pub/${esc(h)}.jpg"`;
  return `src="${BLANK}" data-t="${esc(h)}"`;
}
const csrc = (cover) => cover.startsWith("thumbs/") ? tsrc(cover.slice(7, -4)) : `src="data/${esc(cover)}"`;
const pubUrl = (fid) => (data.lock ? `data/pub/${esc(thumbName(fid))}.jpg` : `data/thumbs/${esc(fid)}.jpg`);
const bannerUrl = (fid) => `data/banner/${esc(data.lock ? thumbName(fid) : fid)}.jpg`;
const thumbCache = new Map();
function encThumb(h) {
  if (!thumbCache.has(h)) thumbCache.set(h, fetch(`data/t/${h}.bin`).then((r) => r.arrayBuffer())
    .then((buf) => decrypt(KEY, buf)).then((plain) => URL.createObjectURL(new Blob([plain], { type: "image/jpeg" }))));
  return thumbCache.get(h);
}
const thumbIO = new IntersectionObserver((entries) => {
  for (const en of entries) {
    if (!en.isIntersecting) continue;
    const img = en.target;
    thumbIO.unobserve(img);
    if (!KEY) continue;
    encThumb(img.dataset.t).then((url) => { if (img.dataset.t) { img.src = url; delete img.dataset.t; } }).catch(() => {});
  }
}, { rootMargin: "800px 0px" });
new MutationObserver((muts) => {
  for (const m of muts) for (const n of m.addedNodes) {
    if (n.nodeType !== 1) continue;
    if (n.matches("img[data-t]")) thumbIO.observe(n);
    n.querySelectorAll?.("img[data-t]").forEach((i) => thumbIO.observe(i));
  }
}).observe(document.body, { childList: true, subtree: true });

function prepData() {
  fileIndex = null;
  tileIndex = null;
  pubSet = null;
  for (const p of data.people) p.photos ||= new Array((p.nP || 0) + (p.nV || 0));
  data._acts = (data.activities || []).map((a, i) => ({
    id: -100 - i, ids: [], key: a.key, name: a.name, day: a.day, special: "activity",
    cover: `thumbs/${a.cover}.jpg`, photos: a.files ? a.files.filter((f) => data.files[f]) : new Array(a.n || 0),
  }));
  data._actOf = {};
  if (!LOCKED) for (const a of data._acts) for (const f of a.photos) (data._actOf[f] ||= []).push(a);
}

async function loadData() {
  try {
    const r = await fetch("data/public.json", { cache: "no-cache" });
    if (r.ok) {
      PUBLIC = await r.json();
      data = PUBLIC; LOCKED = true; prepData();
      await trySavedKey();
    } else {
      const r2 = await fetch("data/data.json", { cache: "no-cache" });
      data = r2.ok ? await r2.json() : null;
      if (data) prepData();
    }
  } catch { data = null; }
  const title = data?.title || data?.folder_name;
  if (title) { const b = document.getElementById("brand"); b.querySelector(".brand-logo")?.remove(); b.textContent = title; document.title = title; }
  if (data?.logo && !document.querySelector(".brand-logo")) {
    document.getElementById("brand").insertAdjacentHTML("afterbegin", `<img class="brand-logo" src="${esc(data.logo)}" alt="Offline">`);
  }
}

async function api(path, body) {
  const r = await fetch(path, {
    method: "POST",
    headers: { "Content-Type": "application/json", "X-Admin-Token": token() },
    body: JSON.stringify(body || {}),
  });
  if (!r.ok) throw new Error((await r.json().catch(() => ({}))).detail || r.statusText);
  return r.json();
}

// ---------- Edit mode (organiser only): name tiles, hide tiles, flag wrong photos ----------
// Works on the static site too: changes are kept in this browser and copied as text,
// which `python -m app.cli apply changes.txt` applies before republishing.
const EDIT_KEY = "photoOrganiserEdits:" + location.pathname;
const editing = () => localStorage.getItem("editMode") === "1";
const edits = () => ({ names: {}, hide: {}, wrong: {}, same: {}, diff: {}, files: {}, ...JSON.parse(localStorage.getItem(EDIT_KEY) || "{}") });
const saveEdits = (e) => { localStorage.setItem(EDIT_KEY, JSON.stringify(e)); drawEditBar(); };
const nameOf = (p) => (editing() && !p.special && edits().names[p.code]) || p.name;
const isHidden = (p) => editing() && !p.special && edits().hide[p.code];

function editText() {
  const e = edits(), lines = [];
  for (const [code, name] of Object.entries(e.names)) if (name) lines.push(`name ${code} ${name}`);
  for (const code of Object.keys(e.hide)) lines.push(`hide ${code}`);
  for (const k of Object.keys(e.wrong)) { const [code, face] = k.split(":"); lines.push(`wrong ${code} ${face}`); }
  for (const k of Object.keys(e.same)) { const [a, b] = k.split(":"); lines.push(`same ${a} ${b}`); }
  for (const k of Object.keys(e.diff)) { const [a, b] = k.split(":"); lines.push(`diff ${a} ${b}`); }
  for (const name of Object.values(e.files)) lines.push(`hide-photo ${name}`);
  return lines;
}

function drawEditBar() {
  let bar = document.getElementById("editbar");
  if (!editing()) { bar?.remove(); return; }
  if (!bar) { bar = document.createElement("div"); bar.id = "editbar"; document.body.appendChild(bar); }
  const n = editText().length;
  bar.innerHTML = `<b>Edit mode</b><span>${n} change${n === 1 ? "" : "s"}</span>
    <button class="primary" id="copyedits" ${n ? "" : "disabled"}>Copy changes</button>
    <button id="clearedits" ${n ? "" : "disabled"}>Clear</button>
    <button id="exitedit">Exit</button>`;
  document.getElementById("copyedits").onclick = async () => {
    const text = editText().join("\n");
    try { await navigator.clipboard.writeText(text); alert("Copied " + n + " changes. Send them over to apply."); }
    catch { prompt("Copy these changes:", text); }
  };
  document.getElementById("clearedits").onclick = () => { if (confirm("Discard all changes?")) { localStorage.removeItem(EDIT_KEY); route(); } };
  document.getElementById("exitedit").onclick = () => { localStorage.removeItem("editMode"); location.hash = "#/"; route(); };
}

// file id -> people (tiles) seen in it, biggest groups first
let fileIndex = null;
function peopleInFile(fid) {
  if (!fileIndex) {
    fileIndex = {};
    for (const p of data.people) {
      if (p.special) continue;
      for (const f of p.photos) (fileIndex[f] ||= []).push(p);
    }
  }
  return (fileIndex[fid] || []).filter((p) => !isHidden(p));
}

function faceChips(fid, current) {
  const others = peopleInFile(fid).filter((p) => p !== current);
  if (!others.length) return "";
  const max = 5, shown = others.slice(0, max);
  return `<div class="chips">${shown.map((p) => `
      <a class="chip" href="#/p/${p.id}" title="${esc(nameOf(p) || "See their photos")}"><img ${csrc(p.cover)} alt="" loading="lazy" ${LOADED}></a>`).join("")}
    ${others.length > max ? `<span class="chip more">+${others.length - max}</span>` : ""}</div>`;
}

// Small line icons (inherit text colour)
const ICON_IMG = '<svg class="ico" viewBox="0 0 24 24" aria-hidden="true"><path d="M4 7.5h3.2L9 5h6l1.8 2.5H20V19H4z"/><circle cx="12" cy="13" r="3.4"/></svg>';
const ICON_FACE = '<svg class="ico" viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="9" r="4"/><path d="M4.5 20c1.4-3.6 4.2-5.2 7.5-5.2s6.1 1.6 7.5 5.2"/></svg>';
const ICON_CAL = '<svg class="ico" viewBox="0 0 24 24" aria-hidden="true"><rect x="4" y="5.5" width="16" height="14" rx="2.5"/><path d="M4 10h16M9 3.5v4M15 3.5v4"/></svg>';
const ICON_DL = '<svg class="ico" viewBox="0 0 24 24" aria-hidden="true"><path d="M12 4v11m0 0-4.5-4.5M12 15l4.5-4.5M5 19.5h14"/></svg>';
const ICON_VID = '<svg class="ico" viewBox="0 0 24 24" aria-hidden="true"><rect x="3" y="6" width="13" height="12" rx="2.5"/><path d="M16 10.5 21 7.5v9l-5-3z"/></svg>';
const LOADED = `onload="this.classList.add('loaded')" onerror="this.classList.add('loaded')"`;
const counts = (photos, videos) =>
  (photos || !videos ? `<span class="stat" title="${plural(photos, "image")}">${ICON_IMG}${photos}</span>` : "") +
  (videos ? `<span class="stat" title="${plural(videos, "video")}">${ICON_VID}${videos}</span>` : "");

// ---------- Activities row ----------
function renderActivities() {
  const acts = data._acts || [];
  if (!acts.length) return "";
  const days = [...new Set(acts.map((a) => a.day || 0))].sort((a, b) => (a || 99) - (b || 99));
  return `<section class="acts"><div class="acts-head"><h2>What we did</h2>${data.story ? '<a class="story-link" href="#/story">See the day-by-day story →</a>' : ""}</div>${days.map((d) => `
    ${d ? `<div class="day-head"><span class="day-pill">Day ${d}</span><span class="day-date">${esc((data.days || {})[d] || "")}</span></div>`
        : `<div class="day-head"><span class="day-date">Highlights</span></div>`}
    <div class="acts-row">${acts.filter((a) => (a.day || 0) === d).map((a, i) => `
      <a class="act" href="#/p/${a.id}" style="--i:${i}">
        <img ${csrc(a.cover)} alt="" loading="lazy" ${LOADED}>
        <span class="act-name">${esc(a.name)}</span>
        <span class="act-n">${a.photos.length}</span>
      </a>`).join("")}</div>`).join("")}</section>`;
}

// ---------- Event banner (full-width hero photo + strip) ----------
const bannerList = () => [data.banner.hero, ...(data.banner.strip || [])].filter(Boolean);
function renderBanner(people) {
  const b = data.banner;
  if (!b || !b.hero) return "";
  let nImg = 0, nVid = 0;
  for (const f of Object.values(data.files)) f.k === "video" ? nVid++ : nImg++;
  if (LOCKED) { nImg = data.stats.nImg; nVid = data.stats.nVid; }
  const n = people.filter((p) => !p.special).length;
  const fmt = (x) => x.toLocaleString("en-IN");
  // Small local thumbnail paints at once; the sharp Drive version fades in over it.
  return `
    <section class="banner">
      <div class="hero" data-banner-idx="0" style="background-image:url('${pubUrl(b.hero)}')">
        <img class="hero-hi" src="${bannerUrl(b.hero)}" alt="" onload="this.classList.add('in')" onerror="this.remove()">
        <div class="hero-txt">
          ${b.kicker ? `<div class="kicker">${esc(b.kicker)}</div>` : ""}
          <div class="hero-title">${esc(b.heading || data.title || "")}</div>
          <div class="hero-actions">
            <button class="hero-cta" id="findbtn" type="button">${ICON_FACE} Find your photos</button>
            <button class="face-stack" id="facestack" type="button" aria-label="Jump to everyone's faces">${people
              .filter((p) => !p.special).slice().sort((a, b) => b.photos.length - a.photos.length).slice(0, 5)
              .map((p) => `<img ${csrc(p.cover)} alt="" ${LOADED}>`).join("")}<span>+${Math.max(0, n - 5)}</span></button>
            ${data.story ? `<a class="hero-cta ghost" id="relive" href="#/story">Relive the trip →</a>` : ""}
          </div>
          <div class="hero-pills"><span>${fmt(n)} people</span><span>${ICON_IMG}${fmt(nImg)} photos</span><span>${ICON_VID}${fmt(nVid)} videos</span></div>
        </div>
      </div>
      ${(b.strip || []).length ? `<div class="strip">${b.strip.map((fid, i) =>
        `<button class="strip-item" data-banner-idx="${i + 1}" aria-label="View photo"><img ${tsrc(fid)} alt="" ${LOADED}></button>`).join("")}</div>` : ""}
      <div class="sig-mini">Built with ❤️ and Claude by <a href="https://www.instagram.com/snehilkhanor/" target="_blank" rel="noopener">@SnehilKhanor</a></div>
    </section>`;
}

// Placeholder shown while data.json loads: shimmering face circles.
function renderSkeleton() {
  app.innerHTML = `
    <div class="sk sk-title"></div><div class="sk sk-sub"></div>
    <div class="faces" style="margin-top:28px">${Array.from({ length: 16 }, (_, i) =>
      `<div class="face" style="--i:${i}"><div class="sk sk-circle"></div><div class="sk sk-line"></div></div>`).join("")}</div>`;
}

const plural = (n, w) => `${n} ${w}${n === 1 ? "" : "s"}`;
const splitKinds = (p) => {
  if (LOCKED) return { photos: { length: p.nP || 0 }, videos: { length: p.nV || 0 } };
  const photos = [], videos = [];
  for (const fid of p.photos) (data.files[fid]?.k === "video" ? videos : photos).push(fid);
  return { photos, videos };
};

// ---------- Home: grid of faces ----------
function renderHome() {
  if (!data || !data.people.length) {
    app.innerHTML = `<p class="muted center">No people found yet. ${data ? "" : "The folder hasn't been scanned. "}
      ${STATIC ? "" : '<a href="#/admin">Admin</a> can start a scan.'}</p>`;
    return;
  }
  const people = data.people.filter((p) => !isHidden(p));
  const me = findMe();
  // Real people first, the "No faces" / "Can't figure" tiles at the end of the grid.
  const tiles = [...people.filter((p) => !p.special), ...people.filter((p) => p.special)];
  const nPeople = tiles.filter((p) => !p.special).length;
  const nDups = editing() && !LOCKED ? dupPairs().length : 0;
  app.innerHTML = `
    ${renderBanner(people)}
    ${me ? `<a class="me-pill" href="#/p/${me.id}"><img ${csrc(me.cover)} alt="" ${LOADED}><span>Your photos</span><span aria-hidden="true">→</span></a>` : ""}
    ${nDups ? `<a class="dup-cta" href="#/dups">Review ${nDups} possible duplicates →</a>` : ""}
    ${renderActivities()}
    <section id="find">
      <h1>Tap your face to see your photos</h1>
      ${data.banner ? "" : `<div class="muted">${nPeople} people · ${data.stats.files} photos & videos</div>`}
      ${people.some((p) => nameOf(p) && !p.special) ? '<div class="toolbar"><input type="text" id="q" placeholder="Search by name…"></div>' : '<div style="height:14px"></div>'}
      <div class="faces" id="faces"></div>
    </section>`;
  const grid = document.getElementById("faces");
  const draw = (q) => {
    q = q.trim().toLowerCase();
    const list = tiles.filter((p) => !q || p.special || (nameOf(p) || "").toLowerCase().includes(q));
    grid.innerHTML = list.map((p, i) => {
        const { photos, videos } = splitKinds(p);
        const name = nameOf(p);
        return `
        <a class="face${p.special ? " special" : ""}" href="#/p/${p.id}" style="--i:${i}">
          <img ${csrc(p.cover)} alt="" loading="lazy" ${LOADED}>
          ${name ? `<span class="name">${esc(name)}</span>` : ""}
          <span class="count">${counts(photos.length, videos.length)}</span>
          ${editing() && !p.special ? `<span class="code">#${p.code}</span>` : ""}
        </a>`;
      }).join("");
  };
  document.getElementById("q")?.addEventListener("input", (e) => draw(e.target.value));
  const toFaces = () => document.getElementById("find").scrollIntoView({ behavior: "smooth", block: "start" });
  document.getElementById("findbtn")?.addEventListener("click", toFaces);
  document.getElementById("facestack")?.addEventListener("click", toFaces);
  app.querySelectorAll("[data-banner-idx]").forEach((el) => el.addEventListener("click", (ev) => {
    if (ev.target.closest("#findbtn, #facestack, #relive")) return;
    if (LOCKED) { location.hash = "#/unlock"; return; }
    openViewer(bannerList(), Number(el.dataset.bannerIdx));
  }));
  draw("");
}

// ---------- One person: their photos and videos ----------
// ---------- "This is me" (remembered on this device) ----------
const ME_KEY = "photoOrganiserMe:" + location.pathname;
function setMe(p) {
  if (!p) { localStorage.removeItem(ME_KEY); return; }
  // Remember the tile code and some of its faces, so it can be found again after re-grouping.
  localStorage.setItem(ME_KEY, JSON.stringify({ code: p.code, faces: Object.values(p.faces || {}).map((x) => x[0]).slice(0, 40) }));
}
function findMe() {
  let me; try { me = JSON.parse(localStorage.getItem(ME_KEY) || "null"); } catch { me = null; }
  if (!me || !data) return null;
  const faces = new Set(me.faces || []);
  return data.people.find((p) => !p.special && p.code === me.code)
    || data.people.find((p) => !p.special && Object.values(p.faces || {}).some((x) => faces.has(x[0])))
    || null;
}
const isMe = (p) => findMe() === p;

// ---------- Full-screen viewer ----------
// Full-quality original straight from Drive (the browser saves it as a file).
const downloadUrl = (fid) => `https://drive.usercontent.google.com/download?id=${encodeURIComponent(fid)}&export=download&confirm=t`;
const hiRes = (fid) => `https://drive.google.com/thumbnail?id=${encodeURIComponent(fid)}&sz=w2000`;
let viewer = null;

function openViewer(list, idx, person) {
  closeViewer(true);
  const el = document.createElement("div");
  el.id = "viewer";
  el.innerHTML = `
    <div class="v-top"><span class="v-count"></span><button class="v-btn v-close" aria-label="Close">✕</button></div>
    <button class="v-btn v-prev" aria-label="Previous">‹</button>
    <div class="v-stage"></div>
    <button class="v-btn v-next" aria-label="Next">›</button>
    <div class="v-bottom"><div class="v-people"></div><div class="v-actions">
      <a class="v-dl" rel="noopener" aria-label="Download">${ICON_DL}<span>Download</span></a>
      ${editing() ? '<button class="v-hide" type="button">Hide photo</button>' : ""}
      <a class="v-open" target="_blank" rel="noopener">Open in Drive ↗</a></div></div>`;
  document.body.appendChild(el);
  document.body.classList.add("no-scroll");
  viewer = { el, list, idx, person };
  history.pushState({ viewer: true }, "");
  el.querySelector(".v-close").onclick = () => history.back();
  el.querySelector(".v-prev").onclick = () => showAt(viewer.idx - 1);
  el.querySelector(".v-next").onclick = () => showAt(viewer.idx + 1);
  let x0 = null, y0 = null;
  el.addEventListener("touchstart", (ev) => { x0 = ev.touches[0].clientX; y0 = ev.touches[0].clientY; }, { passive: true });
  el.addEventListener("touchend", (ev) => {
    if (x0 === null) return;
    const dx = ev.changedTouches[0].clientX - x0, dy = ev.changedTouches[0].clientY - y0;
    if (Math.abs(dx) > 50 && Math.abs(dx) > Math.abs(dy)) showAt(viewer.idx + (dx < 0 ? 1 : -1));
    else if (dy > 90 && Math.abs(dy) > Math.abs(dx)) history.back();  // swipe down closes
    x0 = null;
  });
  showAt(idx);
  requestAnimationFrame(() => el.classList.add("open"));
  const seen = Number(localStorage.getItem("viewerHintSeen") || 0);
  if (list.length > 1 && seen < 3) {
    localStorage.setItem("viewerHintSeen", String(seen + 1));
    const hint = document.createElement("div");
    hint.className = "v-hint";
    hint.innerHTML = "<span>‹</span> Swipe to see more <span>›</span>";
    el.appendChild(hint);
    setTimeout(() => hint.remove(), 3200);
  }
}

function showAt(i) {
  if (!viewer) return;
  const { el, list } = viewer;
  if (i < 0 || i >= list.length) return;
  viewer.idx = i;
  const fid = list[i], f = data.files[fid] || {};
  const stage = el.querySelector(".v-stage");
  el.querySelector(".v-count").textContent = `${i + 1} / ${list.length}`;
  el.querySelector(".v-prev").disabled = i === 0;
  el.querySelector(".v-next").disabled = i === list.length - 1;
  el.querySelector(".v-open").href = driveUrl(fid);
  el.querySelector(".v-dl").href = downloadUrl(fid);
  const hideBtn = el.querySelector(".v-hide");
  if (hideBtn) {
    const draw = () => {
      const on = !!edits().files[fid];
      hideBtn.textContent = on ? "↺ Unhide" : "Hide photo";
      hideBtn.classList.toggle("on", on);
      el.classList.toggle("is-hidden", on);
      document.querySelectorAll(`[data-fid="${CSS.escape(fid)}"]`).forEach((c) => c.classList.toggle("xhidden", on));
    };
    hideBtn.onclick = () => {
      const x = edits();
      if (x.files[fid]) delete x.files[fid];
      else x.files[fid] = (f.n || fid).replace(/^copy of /i, "").replace(/\.[^.]+$/, "");
      saveEdits(x); draw();
    };
    draw();
  }
  el.querySelector(".v-people").innerHTML = peopleInFile(fid).slice(0, 8).map((p) =>
    `<a class="chip" href="#/p/${p.id}" title="${esc(nameOf(p) || "See their photos")}"><img ${csrc(p.cover)} alt="" ${LOADED}></a>`).join("");
  el.querySelectorAll(".v-people .chip").forEach((a) => a.addEventListener("click", () => closeViewer(true)));
  if (f.k === "video") {
    stage.innerHTML = `<div class="v-video" style="aspect-ratio:${f.a || 1.778}">
        <img ${tsrc(fid)} alt=""><button class="v-playbtn" aria-label="Play video"><span class="play"></span></button></div>`;
    stage.querySelector(".v-playbtn").onclick = () => {
      stage.querySelector(".v-video").innerHTML =
        `<iframe src="https://drive.google.com/file/d/${encodeURIComponent(fid)}/preview" allow="autoplay; fullscreen" allowfullscreen></iframe>`;
    };
  } else {
    // Show the small thumbnail at once, swap in the sharp version when it arrives.
    stage.innerHTML = `<img class="v-img low" ${tsrc(fid)} alt="">`;
    const hi = new Image();
    hi.onload = () => { const img = stage.querySelector(".v-img"); if (img && viewer?.list[viewer.idx] === fid) { delete img.dataset.t; img.src = hi.src; img.classList.remove("low"); } };
    hi.src = hiRes(fid);
  }
  for (const j of [i - 1, i + 1]) {  // preload neighbours
    const n = list[j];
    if (n && data.files[n]?.k !== "video") new Image().src = hiRes(n);
  }
}

function closeViewer(silent) {
  if (!viewer) return;
  viewer.el.remove();
  viewer = null;
  document.body.classList.remove("no-scroll");
  if (silent && history.state?.viewer) history.replaceState(null, "");
}
window.addEventListener("popstate", () => { if (viewer) closeViewer(); });
document.addEventListener("keydown", (ev) => {
  if (!viewer) return;
  if (ev.key === "Escape") history.back();
  if (ev.key === "ArrowRight") showAt(viewer.idx + 1);
  if (ev.key === "ArrowLeft") showAt(viewer.idx - 1);
});

const NOTES = {
  noface: "Photos and videos where no face was detected: scenery, food, action shots…",
  activity: "Everything we found from this part of the trip.",
  unknown: "Faces we couldn't match to anyone with confidence: blurry, dark, far away or turned away. You may be in here!",
};
let currentTab = "all";
let currentAct = null;  // activity filter on a person's page

function renderPerson(id, tab) {
  const p = data?.people.find((x) => x.id === id || x.ids.includes(id)) || data?._acts?.find((x) => x.id === id);
  if (!p) { app.innerHTML = `<p class="center">Person not found. <a href="#/">Back</a></p>`; return; }
  const admin = !STATIC && !!token();
  const edit = editing() && !p.special;
  const { photos, videos } = splitKinds(p);
  if (tab) currentTab = tab;
  const actsHere = p.special === "activity" ? [] : (data._acts || [])
    .map((a) => ({ a, n: p.photos.filter((f) => (data._actOf[f] || []).includes(a)).length }))
    .filter((x) => x.n > 0).sort((x, y) => y.n - x.n);
  if (currentAct && !actsHere.some((x) => x.a.key === currentAct)) currentAct = null;
  const inAct = (f) => !currentAct || (data._actOf[f] || []).some((a) => a.key === currentAct);
  const list = currentTab === "timeline" ? []  // the timeline renders its own grid
    : (currentTab === "videos" ? videos : currentTab === "images" ? photos : p.photos).filter(inAct);
  const e = edits();
  const name = nameOf(p);
  const mine = isMe(p);
  app.innerHTML = `
    <p><a href="#/" class="back">← Everyone at the event</a></p>
    <div class="person-head">
      <img ${csrc(p.cover)} alt="" class="${p.special ? "square" : ""}">
      <div>
        ${p.special === "activity" && p.day ? `<div class="day-head"><span class="day-pill">Day ${p.day}</span><span class="day-date">${esc((data.days || {})[p.day] || "")}</span></div>` : ""}
        <h1>${name ? esc(name) : mine ? "Your photos" : "Photos of this person"}</h1>
        <div class="muted">${p.special ? NOTES[p.special] + "<br>" : ""}Tap a photo to view it</div>
        ${!p.special && !edit ? `<button class="me-btn${mine ? " on" : ""}" id="me">${mine ? "✓ This is you" : "This is me"}</button>
          ${mine ? '<span class="muted me-hint">This page will open first next time. <a href="#" id="notme">Not you?</a></span>' : ""}` : ""}
        ${admin && !p.special ? `
          <div class="row" style="margin-top:10px">
            <input type="text" id="name" placeholder="Name (same name = merged)" value="${esc(p.name || "")}">
            <button class="primary" id="save">Save name</button>
            <button id="hide" title="Hide this group (e.g. a stranger or a bad match)">Hide</button>
          </div>` : ""}
        ${edit ? `
          <div class="row" style="margin-top:10px">
            <input type="text" id="ename" placeholder="Name this person (same name on two tiles merges them)" value="${esc(e.names[p.code] || p.name || "")}">
            <button class="primary" id="esave">Save</button>
            <button id="ehide">${e.hide[p.code] ? "Unhide" : "Hide tile"}</button>
            <button id="emerge">Merge with…</button>
          </div>
          ${mergedWith(p).length ? `<div class="muted">Marked as the same person as: ${mergedWith(p).map((c) => `#${c}`).join(", ")}</div>` : ""}
          <div class="muted">Tile #${p.code}. Tap “Not them” on any photo that isn't this person.</div>` : ""}
      </div>
    </div>
    <div class="tabs">
      <button class="tab ${currentTab === "all" ? "active" : ""}" data-tab="all">All <span>${p.photos.length}</span></button>
      ${p.special ? "" : `<button class="tab ${currentTab === "timeline" ? "active" : ""}" data-tab="timeline">${ICON_CAL} Timeline</button>`}
      <button class="tab ${currentTab === "images" ? "active" : ""}" data-tab="images" ${photos.length ? "" : "disabled"} aria-label="Images">${ICON_IMG}<em class="lbl"> Images</em> <span>${photos.length}</span></button>
      <button class="tab ${currentTab === "videos" ? "active" : ""}" data-tab="videos" ${videos.length ? "" : "disabled"} aria-label="Videos">${ICON_VID}<em class="lbl"> Videos</em> <span>${videos.length}</span></button>
    </div>
    ${currentTab === "timeline" ? renderTimeline(p) : ""}
    ${actsHere.length > 1 && currentTab !== "timeline" ? `<div class="act-chips">
      <button class="act-chip ${currentAct ? "" : "on"}" data-act="">Everything</button>
      ${actsHere.map(({ a, n }) => `<button class="act-chip ${currentAct === a.key ? "on" : ""}" data-act="${esc(a.key)}">${a.day ? `<em>D${a.day}</em> ` : ""}${esc(a.name)} <span>${n}</span></button>`).join("")}
    </div>` : ""}
    <div class="photos${edit ? " editing" : ""}" ${currentTab === "timeline" ? "hidden" : ""}>${list.map((fid, i) => {
      const f = data.files[fid] || {};
      const fb = p.faces?.[fid] || [];
      const face = fb[0];
      const wrongKey = `${p.code}:${face}`;
      const wrong = edit && face && e.wrong[wrongKey];
      return `
        <div class="photo${wrong ? " wrong" : ""}${editing() && e.files[fid] ? " xhidden" : ""}" data-fid="${esc(fid)}" style="--i:${i}" data-idx="${i}" role="button" tabindex="0" aria-label="${f.k === "video" ? "Video" : "Photo"} ${i + 1}">
          <div class="thumb" style="aspect-ratio:${f.a || 1.333}">
            <img ${tsrc(fid)} alt="" loading="lazy" ${LOADED}>
            ${f.k === "video" ? '<span class="play" aria-hidden="true"></span>' : ""}
            ${edit && fb.length === 5 ? `<span class="facebox" style="left:${fb[1]}%;top:${fb[2]}%;width:${fb[3]}%;height:${fb[4]}%"></span>` : ""}
            ${faceChips(fid, p)}
          </div>
          ${edit ? `<div class="meta">
            <div class="fname" title="${esc(f.n)}">${esc(f.n)}</div>
            ${face ? `<button class="notthem" data-key="${wrongKey}">${wrong ? "Undo" : "✕ Not them"}</button>` : ""}
          </div>` : ""}
        </div>`;
    }).join("") || (currentTab === "timeline" ? "" : '<p class="muted">Nothing here.</p>')}</div>`;

  app.querySelectorAll(".photo").forEach((card) => {
    const open = (ev) => {
      if (ev.target.closest(".chip, .notthem")) return;
      openViewer(list, Number(card.dataset.idx), p);
    };
    card.addEventListener("click", open);
    card.addEventListener("keydown", (ev) => { if (ev.key === "Enter") open(ev); });
  });
  document.getElementById("me")?.addEventListener("click", () => { mine ? setMe(null) : setMe(p); renderPerson(id); });
  document.getElementById("notme")?.addEventListener("click", (ev) => { ev.preventDefault(); setMe(null); renderPerson(id); });
  addSignature();
  app.querySelectorAll(".tab").forEach((b) => (b.onclick = () => renderPerson(id, b.dataset.tab)));
  app.querySelectorAll(".tl-ph").forEach((b) => b.addEventListener("click", () =>
    openViewer(timelineList, Number(b.dataset.idx), p)));
  app.querySelectorAll(".act-chip").forEach((b) => (b.onclick = () => { currentAct = b.dataset.act || null; renderPerson(id); }));
  if (edit) {
    document.getElementById("esave").onclick = () => {
      const x = edits(); const v = document.getElementById("ename").value.trim();
      if (v && v !== p.name) x.names[p.code] = v; else delete x.names[p.code];
      saveEdits(x); renderPerson(id);
    };
    document.getElementById("emerge").onclick = () => openMergePicker(p, () => renderPerson(id));
    document.getElementById("ehide").onclick = () => {
      const x = edits(); if (x.hide[p.code]) delete x.hide[p.code]; else x.hide[p.code] = true;
      saveEdits(x); renderPerson(id);
    };
    app.querySelectorAll(".notthem").forEach((b) => (b.onclick = () => {
      const x = edits(); if (x.wrong[b.dataset.key]) delete x.wrong[b.dataset.key]; else x.wrong[b.dataset.key] = true;
      saveEdits(x); renderPerson(id);
    }));
  }
  if (admin && !p.special) {
    const save = async (name) => {
      try { await api("/api/rename", { ids: p.ids, name }); await loadData(); route(); }
      catch (err) { alert(err.message); }
    };
    document.getElementById("save").onclick = () => save(document.getElementById("name").value);
    document.getElementById("hide").onclick = () => confirm("Hide this group?") && save("__hidden__").then(() => (location.hash = "#/"));
  }
}

// ---------- Admin ----------
let poll = null;
function renderAdmin() {
  app.innerHTML = `
    <div class="panel">
      <h2>Admin token</h2>
      <div class="row">
        <input type="password" id="tok" placeholder="ADMIN_TOKEN" value="${esc(token())}">
        <button id="savetok">Save</button>
        <button id="logout">Log out</button>
      </div>
      <div id="tokmsg" class="muted">Once saved, you can rename/merge/hide people from their page.</div>
    </div>
    <div class="panel">
      <h2>Scan a Google Drive folder</h2>
      <p class="muted">The folder must be shared as “Anyone with the link”. Only JPG and video files are scanned (RAW files are skipped).
        Re-scans only process new or changed files.</p>
      <div class="row"><input type="text" id="folder" placeholder="https://drive.google.com/drive/folders/… (blank = last folder)"></div>
      <div class="row">
        <button class="primary" id="scan">Scan</button>
        <button id="full" title="Forget the cache and re-process every file">Full re-scan</button>
      </div>
      <div id="status" class="muted"></div>
    </div>`;
  document.getElementById("savetok").onclick = async () => {
    localStorage.setItem("adminToken", document.getElementById("tok").value.trim());
    const msg = document.getElementById("tokmsg");
    try { await api("/api/check-token"); msg.textContent = "Token OK."; msg.className = "muted"; }
    catch (e) { msg.textContent = e.message; msg.className = "error"; }
  };
  document.getElementById("logout").onclick = () => { localStorage.removeItem("adminToken"); renderAdmin(); };
  const start = (full) => async () => {
    if (full && !confirm("Re-process every file from scratch?")) return;
    try { await api("/api/scan", { folder: document.getElementById("folder").value.trim() || null, full }); refresh(); }
    catch (e) { alert(e.message); }
  };
  document.getElementById("scan").onclick = start(false);
  document.getElementById("full").onclick = start(true);
  refresh();
}

async function refresh() {
  clearTimeout(poll);
  const el = document.getElementById("status");
  if (!el) return;
  const s = await fetch("/api/status").then((r) => r.json()).catch(() => ({}));
  const running = ["listing", "scanning", "clustering"].includes(s.state);
  let html = `<p><b>Status:</b> ${esc(s.state || "idle")} ${s.message ? "— " + esc(s.message) : ""}</p>`;
  if (s.state === "scanning" && s.total) {
    html += `<progress max="${s.total}" value="${s.done}"></progress>
      <p>${s.done} / ${s.total} files · ${s.faces} faces found · ${s.errors} errors</p>`;
  }
  if (s.state === "error") html = `<p class="error">Error: ${esc(s.message)}</p>`;
  el.innerHTML = html;
  document.getElementById("scan").disabled = document.getElementById("full").disabled = running;
  if (running) poll = setTimeout(refresh, 2000);
  else if (s.state === "done") loadData();
}

// ---------- Story: the trip day by day ----------
function renderStory() {
  const st = data.story;
  if (!st) { location.replace("#/"); return; }
  const byKey = new Map((data._acts || []).map((a) => [a.key, a]));
  let nImg = 0, nVid = 0;
  for (const f of Object.values(data.files)) f.k === "video" ? nVid++ : nImg++;
  const fmt = (x) => x.toLocaleString("en-IN");
  const [h1, h2] = (st.heading || "").split("|");
  const lists = [];
  const pick = (files) => {  // cover-quality first, then spread across the moment
    const imgs = files.filter((f) => data.files[f]?.k !== "video");
    const src = imgs.length >= 5 ? imgs : files;
    if (src.length <= 5) return src;
    return [0, 1, 2, 3, 4].map((i) => src[Math.floor((i * (src.length - 1)) / 4)]);
  };
  app.innerHTML = `
    <p><a href="#/" class="back">← Back to the event</a></p>
    <section class="story">
      <div class="kicker2">${esc(data.banner?.kicker || "")}</div>
      <h1 class="story-h">${esc(h1 || "")}${h2 ? `<br><span>${esc(h2)}</span>` : ""}</h1>
      ${st.sub ? `<p class="muted">${esc(st.sub)}</p>` : ""}
      <div class="story-stats">
        <div><b>${(st.days || []).length}</b>days</div>
        ${st.founders ? `<div><b>${fmt(st.founders)}</b>founders</div>` : ""}
        <div><b>${fmt(nImg)}</b>photos</div><div><b>${fmt(nVid)}</b>videos</div>
      </div>
      ${(st.days || []).map((d) => `
        <div class="day-head"><span class="day-pill">Day ${d.day}</span><span class="day-date">${esc(d.date || "")}</span></div>
        ${(d.items || []).map((it) => {
          const acts = (it.acts || []).map((k) => byKey.get(k)).filter(Boolean);
          const files = [...new Set(acts.flatMap((a) => a.photos))];
          if (!files.length) return "";
          const shown = pick(files);
          const li = lists.push(files) - 1;
          return `<div class="moment">
            <div class="m-time">${esc(it.time || "")}</div>
            <div class="m-body">
              <div class="m-title">${esc(it.title)}</div>
              ${it.desc ? `<div class="m-desc">${esc(it.desc)}</div>` : ""}
              <div class="m-grid">${shown.map((f) => `<button class="m-ph" data-list="${li}" data-idx="${files.indexOf(f)}" aria-label="View photo">
                <img ${tsrc(f)} alt="" loading="lazy" ${LOADED}>${data.files[f]?.k === "video" ? '<span class="play"></span>' : ""}</button>`).join("")}</div>
              <div class="m-links">${acts.length === 1
                ? `<a href="#/p/${acts[0].id}">See all ${fmt(acts[0].photos.length)} →</a>`
                : acts.map((a) => `<a href="#/p/${a.id}">${esc(a.name)} ${fmt(a.photos.length)}</a>`).join("")}</div>
            </div>
          </div>`;
        }).join("")}`).join("")}
      ${st.outro ? `<p class="story-outro">${esc(st.outro)}</p>` : ""}
    </section>`;
  app.querySelectorAll(".m-ph").forEach((b) => b.addEventListener("click", () =>
    openViewer(lists[Number(b.dataset.list)], Number(b.dataset.idx))));
}

// ---------- A person's own trip, day by day ----------
let timelineList = [];
function renderTimeline(p) {
  const mine = new Set(p.photos);
  const acts = (data._acts || []).filter((a) => a.day);
  // Use the story's order of moments when there is one.
  const rank = new Map();
  (data.story?.days || []).forEach((d) => (d.items || []).forEach((it, i) =>
    (it.acts || []).forEach((k) => rank.set(k, d.day * 100 + i))));
  acts.sort((a, b) => (rank.get(a.key) ?? a.day * 100 + 99) - (rank.get(b.key) ?? b.day * 100 + 99));
  timelineList = [];
  const seen = new Set();
  const block = (title, files) => {
    const start = timelineList.length;
    timelineList.push(...files);
    return `<div class="tl-act"><div class="tl-title">${esc(title)} <span>${files.length}</span></div>
      <div class="tl-grid">${files.map((f, i) => `<button class="tl-ph${editing() && edits().files[f] ? " xhidden" : ""}" data-fid="${esc(f)}" data-idx="${start + i}" aria-label="View">
        <img ${tsrc(f)} alt="" loading="lazy" ${LOADED}>${data.files[f]?.k === "video" ? '<span class="play"></span>' : ""}</button>`).join("")}</div></div>`;
  };
  let html = "";
  for (const d of [...new Set(acts.map((a) => a.day))].sort()) {
    const parts = acts.filter((a) => a.day === d).map((a) => {
      const files = a.photos.filter((f) => mine.has(f) && !seen.has(f));
      files.forEach((f) => seen.add(f));
      return files.length ? block(a.name, files) : "";
    }).join("");
    if (parts) html += `<div class="day-head"><span class="day-pill">Day ${d}</span><span class="day-date">${esc((data.days || {})[d] || "")}</span></div>${parts}`;
  }
  const rest = p.photos.filter((f) => !seen.has(f));
  if (rest.length) html += `<div class="day-head"><span class="day-date">Other moments</span></div>${block("Everything else", rest)}`;
  return `<div class="timeline">${html || '<p class="muted">Nothing here yet.</p>'}</div>`;
}

// ---------- Merge picker (edit mode, from a person's page) ----------
function mergedWith(p) {
  const out = [];
  for (const k of Object.keys(edits().same)) {
    const [a, b] = k.split(":").map(Number);
    if (a === p.code) out.push(b); else if (b === p.code) out.push(a);
  }
  return out;
}

function openMergePicker(p, done) {
  const others = data.people.filter((x) => !x.special && x !== p && !isHidden(x));
  // Likely duplicates first (from the published suggestions), then everyone by photo count.
  const score = new Map();
  (data.similar?.[p.code] || []).forEach((c, i) => score.set(c, 1 - i / 100));  // most similar looks first
  for (const [a, b, sim] of data.dups || []) {
    if (a === p.code) score.set(b, 1 + sim); else if (b === p.code) score.set(a, 1 + sim);
  }
  others.sort((x, y) => (score.get(y.code) || 0) - (score.get(x.code) || 0) || y.photos.length - x.photos.length);
  const already = new Set(mergedWith(p));
  const el = document.createElement("div");
  el.id = "picker";
  el.innerHTML = `
    <div class="pk-panel" role="dialog" aria-label="Merge with">
      <div class="pk-head"><img ${csrc(p.cover)} alt=""><div><b>Same person as…</b>
        <div class="muted">Tap the tile that is also this person. Suggested matches first.</div></div>
        <button class="v-btn pk-close" aria-label="Close">✕</button></div>
      <div class="pk-grid">${others.map((x) => `
        <button class="pk-face${already.has(x.code) ? " on" : ""}" data-code="${x.code}">
          <img ${csrc(x.cover)} alt="" loading="lazy" ${LOADED}>
          ${score.has(x.code) ? `<span class="pk-tag">${score.get(x.code) > 1 ? "Suggested" : "Looks similar"}</span>` : ""}
          <span class="pk-n">${x.photos.length}</span>
        </button>`).join("")}</div>
    </div>`;
  document.body.appendChild(el);
  document.body.classList.add("no-scroll");
  const close = () => { el.remove(); document.body.classList.remove("no-scroll"); done(); };
  el.querySelector(".pk-close").onclick = close;
  el.addEventListener("click", (ev) => { if (ev.target === el) close(); });
  el.querySelectorAll(".pk-face").forEach((b) => (b.onclick = () => {
    const other = Number(b.dataset.code);
    const x = edits(); const k1 = `${p.code}:${other}`, k2 = `${other}:${p.code}`;
    if (x.same[k1] || x.same[k2]) { delete x.same[k1]; delete x.same[k2]; b.classList.remove("on"); }
    else { x.same[k1] = true; b.classList.add("on"); }
    saveEdits(x);
  }));
}

// ---------- Duplicate review (edit mode) ----------
// Pairs of tiles that look alike; "Same person" merges them without needing a name.
// Tile codes change when groups change (a code is the cover face), so answers are matched
// through the faces they named: any face id -> the tile that now contains it.
let tileIndex = null;
function tileOf(code) {
  if (!tileIndex) {
    tileIndex = new Map();
    for (const p of data.people) {
      if (p.special) continue;
      tileIndex.set(p.code, p.code);
      for (const v of Object.values(p.faces || {})) if (!tileIndex.has(v[0])) tileIndex.set(v[0], p.code);
    }
  }
  return tileIndex.get(Number(code)) ?? Number(code);
}

function dupPairs() {
  const byCode = new Map(data.people.filter((p) => !p.special).map((p) => [p.code, p]));
  const e = edits();
  const parent = {};  // union-find over "same" answers, so A~B and B~C hides A,C
  const find = (x) => (parent[x] === undefined || parent[x] === x ? x : (parent[x] = find(parent[x])));
  for (const k of Object.keys(e.same)) { const [a, b] = k.split(":").map(tileOf); parent[find(a)] = find(b); }
  const different = new Set(Object.keys(e.diff).map((k) => k.split(":").map(tileOf).sort().join(":")));
  return (data.dups || []).filter(([a, b]) => byCode.has(a) && byCode.has(b))
    .filter(([a, b]) => find(a) !== find(b) && !different.has([a, b].sort().join(":")));
}

function renderDups() {
  const byCode = new Map(data.people.filter((p) => !p.special).map((p) => [p.code, p]));
  const pairs = dupPairs();
  const e = edits();
  const done = Object.keys(e.same || {}).length + Object.keys(e.diff || {}).length;
  const tile = (p) => `<a class="dup-face" href="#/p/${p.id}"><img ${csrc(p.cover)} alt="" ${LOADED}>
      <span>${counts(splitKinds(p).photos.length, splitKinds(p).videos.length)}</span></a>`;
  app.innerHTML = `
    <p><a href="#/" class="back">← Everyone</a></p>
    <h1>Same person?</h1>
    <div class="muted">Most similar first. Answered: ${done} · left: ${pairs.length}. Tap a face to see that person's photos.</div>
    ${pairs.length ? (() => {
      const [a, b, s] = pairs[0];
      return `<div class="dup-card">
        <div class="dup-pair">${tile(byCode.get(a))}${tile(byCode.get(b))}</div>
        <div class="dup-actions">
          <button class="primary" id="same">✓ Same person</button>
          <button id="diff">✕ Different</button>
        </div>
        <button class="dup-skip" id="stop">I'm done for now</button>
      </div>`;
    })() : `<p class="muted" style="margin-top:20px">No more suggestions. Use “Copy changes” below to send your answers.</p>`}`;
  const answer = (kind) => {
    const [a, b] = pairs[0];
    const x = edits(); (x[kind] ||= {})[`${a}:${b}`] = true; saveEdits(x); renderDups();
  };
  document.getElementById("same")?.addEventListener("click", () => answer("same"));
  document.getElementById("diff")?.addEventListener("click", () => answer("diff"));
  document.getElementById("stop")?.addEventListener("click", () => (location.hash = "#/"));
}

// ---------- Signature ----------
const SIGNATURE = `<footer class="sig">Built with <span aria-label="love">❤️</span> and Claude by
  <a href="https://www.instagram.com/snehilkhanor/" target="_blank" rel="noopener">@SnehilKhanor</a></footer>`;
function addSignature() { if (!app.querySelector(".sig")) app.insertAdjacentHTML("beforeend", SIGNATURE); }

// ---------- Passcode screen ----------
function renderUnlock() {
  app.innerHTML = `
    <p><a href="#/" class="back">← Back to the event</a></p>
    <section class="unlock">
      <div class="lock-ico" aria-hidden="true">🔒</div>
      <h1>Enter the passcode</h1>
      <p class="muted">The photos and videos are just for the people who were there. Ask in the group for the passcode.</p>
      <form id="unlockf">
        <input type="password" id="pc" placeholder="Passcode" autocomplete="current-password" autocapitalize="off" spellcheck="false" required>
        <button class="primary" type="submit">Unlock</button>
      </form>
      <p class="unlock-err" hidden>That's not it. Try again.</p>
    </section>`;
  const f = document.getElementById("unlockf"), err = app.querySelector(".unlock-err");
  document.getElementById("pc").focus();
  f.onsubmit = async (ev) => {
    ev.preventDefault();
    const btn = f.querySelector("button");
    btn.disabled = true; btn.textContent = "Unlocking…"; err.hidden = true;
    try {
      await tryPasscode(document.getElementById("pc").value);
      if (location.hash.startsWith("#/unlock")) location.replace("#/"); else route();
    } catch {
      err.hidden = false; btn.disabled = false; btn.textContent = "Unlock";
      document.getElementById("pc").select();
    }
  };
}

// ---------- Router ----------
let firstRoute = true;
async function route() {
  clearTimeout(poll);
  const h = location.hash;
  if (h.startsWith("#/admin") && !STATIC) return renderAdmin();
  if (h.startsWith("#/edit")) { localStorage.setItem("editMode", "1"); location.replace("#/"); return; }
  if (!data) { renderSkeleton(); await loadData(); }
  drawEditBar();
  if (LOCKED && /^#\/(p\/|story|dups|unlock)/.test(h)) { renderUnlock(); addSignature(); window.scrollTo(0, 0); return; }
  if (h.startsWith("#/unlock")) { location.replace("#/"); return; }
  if (firstRoute) {
    firstRoute = false;
    const me = (h === "" || h === "#/") && !editing() ? findMe() : null;
    if (me) { location.replace(`#/p/${me.id}`); return; }  // hashchange re-routes
  }
  if (h.startsWith("#/story")) { renderStory(); addSignature(); window.scrollTo(0, 0); return; }
  if (h.startsWith("#/dups") && editing()) { renderDups(); addSignature(); window.scrollTo(0, 0); return; }
  const m = h.match(/^#\/p\/(-?\d+)/);
  if (m) { currentTab = "all"; currentAct = null; renderPerson(Number(m[1])); window.scrollTo(0, 0); }
  else renderHome();
  addSignature();
}
window.addEventListener("hashchange", route);
route();
