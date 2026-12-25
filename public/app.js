/* ============================================================
   Next Study — batches, lectures, notes & quizzes (real data)
   SPA router. All data comes live from the catalogue API
   through the same-origin /api/* proxy (Cloudflare Function).
   ============================================================ */
"use strict";

/* ---------------- helpers ---------------- */
const $ = (s, el) => (el || document).querySelector(s);
const $$ = (s, el) => Array.from((el || document).querySelectorAll(s));
const esc = (s) =>
  String(s == null ? "" : s)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
const stripHtml = (s) => {
  const d = document.createElement("div");
  d.innerHTML = String(s || "");
  return (d.textContent || "").trim();
};
const fmtDate = (s) => {
  if (!s) return "";
  const d = new Date(s);
  if (isNaN(d)) return String(s);
  return d.toLocaleDateString("en-IN", { day: "numeric", month: "short", year: "numeric" });
};
const inr = (n) => {
  const v = Number(n);
  if (!isFinite(v) || v <= 0) return null;
  return "₹" + Math.round(v).toLocaleString("en-IN");
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** Attachment (image/pdf object) -> direct URL */
function fileUrl(f) {
  if (!f) return "";
  if (typeof f === "string") return f;
  if (f.directUrl) return f.directUrl;
  if (f.baseUrl && f.key) return f.baseUrl.replace(/\/?$/, "/") + f.key.replace(/^\//, "");
  if (f.url) return f.url;
  return "";
}
/** PDF through our /api/pdf relay (forces application/pdf + same-origin viewer) */
const pdfProxy = (u) => (u ? `/api/pdf?u=${encodeURIComponent(u)}` : "");

let routeToken = 0; // cancels stale page loads
let playerCleanup = null;
let carouselTimer = null;

function toast(msg, ms = 3200) {
  $$(".toast").forEach((t) => t.remove());
  const t = document.createElement("div");
  t.className = "toast";
  t.textContent = msg;
  document.body.appendChild(t);
  setTimeout(() => t.remove(), ms);
}

function navigate(url) {
  if (url === location.pathname + location.search) return route();
  history.pushState({}, "", url);
  route();
}
document.addEventListener("click", (e) => {
  const a = e.target.closest("a[data-link]");
  if (!a) return;
  const href = a.getAttribute("href");
  if (!href || href.startsWith("http") || href.startsWith("#")) return;
  e.preventDefault();
  navigate(href);
});
window.addEventListener("popstate", () => route());

/* ---------------- API client ---------------- */
const CLIENT_HEADERS = {
  "client-type": "WEB",
  "client-id": "5eb393ee95fab7468a79d189",
  "client-version": "201",
};

async function apiJson(path, opts = {}) {
  const tries = opts.tries || 3;
  let lastErr = null;
  for (let i = 0; i < tries; i++) {
    try {
      const res = await fetch(path, {
        method: opts.method || "GET",
        headers: { ...CLIENT_HEADERS, ...(opts.headers || {}), ...(opts.body ? { "content-type": "application/json" } : {}) },
        body: opts.body ? JSON.stringify(opts.body) : undefined,
        cache: "no-store",
      });
      const data = await res.json().catch(() => null);
      if (data && (data.relayRateLimited || (data.success === false && /rate-limited|temporarily busy|currently unavailable|cooldown/i.test(data.message || "")))) {
        lastErr = new Error(data.message || "Relay rate limited");
        await sleep(700 * (i + 1));
        continue;
      }
      if (!res.ok && !data) throw new Error("Request failed (" + res.status + ")");
      return data;
    } catch (err) {
      lastErr = err;
      await sleep(600 * (i + 1));
    }
  }
  throw lastErr || new Error("Request failed");
}

async function apiPaged(buildPath, pages = 12) {
  let all = [];
  let hasMore = true;
  for (let p = 1; p <= pages && hasMore; p++) {
    const d = await apiJson(buildPath(p));
    if (!d || d.success === false) break;
    const rows = Array.isArray(d.data) ? d.data : [];
    all = all.concat(rows);
    hasMore = !!d.hasMore;
    if (!rows.length) break;
  }
  return all;
}

/* ---------------- shell ---------------- */
function shell(view) {
  const path = location.pathname;
  const nav = (href, label, match) =>
    `<a data-link href="${href}" class="${path === match || (match === "/study/batches" && path.startsWith("/study/batches")) ? "active" : ""}">${label}</a>`;
  $("#app").innerHTML = `
    <header class="topbar"><div class="topbar-inner">
      <a class="brand" data-link href="/"><img src="/img/logo.jpg" alt="Next Study" onerror="this.style.display='none'"/><span>Next<b>Study</b></span></a>
      <nav class="nav">
        ${nav("/", "Home", "/")}
        ${nav("/study/batches", "Batches", "/study/batches")}
        ${nav("/mybatches", "My Batches", "/mybatches")}
        ${nav("/contact", "Contact", "/contact")}
      </nav>
      <div class="spacer"></div>
    </div></header>
    <main class="wrap" id="view">${view}</main>
    <footer class="site">Next Study — lectures, notes &amp; practice quizzes. Content streams live from the course catalogue.</footer>`;
}
const loading = (msg = "Loading…") =>
  `<div class="center-pad"><img src="/img/logo.jpg" class="boot-logo" alt="" onerror="this.remove()"/><div class="spinner"></div><p>${esc(msg)}</p></div>`;
const loadErr = (msg) =>
  `<div class="errbox">⚠ ${esc(msg || "Couldn't load this right now.")}
   <div style="margin-top:10px"><button class="btn sm" onclick="route()">↻ Retry</button>
   <a class="btn sm ghost" data-link href="/study/batches">Browse batches</a></div></div>`;
const crumbs = (items) =>
  `<nav class="crumbs">${items.map((c, i) =>
    i === items.length - 1 ? `<span>${esc(c.label)}</span>` : `<a data-link href="${c.href}">${esc(c.label)}</a><span class="sep">›</span>`
  ).join("")}</nav><style></style>`;
const qs = (o) => {
  const p = new URLSearchParams();
  Object.entries(o).forEach(([k, v]) => { if (v !== undefined && v !== null && v !== "") p.set(k, v); });
  return p.toString();
};

/* ============================================================
   HOME — carousel, search, today's classes, batch grid
   ============================================================ */
let homeState = { page: 1, totalPages: 1, query: "" };

function batchCard(b) {
  const id = b.batchId || b._id;
  const href = `/study/batches/${encodeURIComponent(id)}`;
  const img = typeof b.batchImage === "string" ? b.batchImage : fileUrl(b.batchImage);
  const price = inr(b.batchPrice);
  const initials = esc((b.batchName || "?").split(/\s+/).slice(0, 2).map((w) => w[0]).join("").toUpperCase());
  return `<article class="card">
    <div class="card-img">
      <a data-link href="${href}" class="card-link" aria-label="${esc(b.batchName || b.name || "Open batch")}">
        ${img ? `<img loading="lazy" src="${esc(img)}" alt="${esc(b.batchName)}" onerror="var f=this.nextElementSibling; this.remove(); if(f) f.style.display='grid';"/>` : ""}
        <div class="fallback" ${img ? 'style="display:none"' : ""}>${initials}</div>
      </a>
      ${price ? `<span class="badge">Sale</span>` : `<span class="badge">Free</span>`}
      ${b.language ? `<span class="badge lang">${esc(b.language)}</span>` : ""}
    </div>
    <div class="card-body">
      <h3><a data-link href="${href}">${esc(b.batchName || b.name)}</a></h3>
      ${b.byName ? `<p class="sub">${esc(b.byName)}</p>` : ""}
      <p class="dates">${b.startDate ? fmtDate(b.startDate) : ""}${b.endDate ? " → " + fmtDate(b.endDate) : ""}</p>
      <p class="price">${price ? `<span class="free">${price}</span>` : `<span class="free">FREE</span>`}</p>
      <a class="btn block" data-link href="${href}">View Batch</a>
    </div></article>`;
}

async function pageHome() {
  const token = ++routeToken;
  shell(`
    <div class="carousel" id="carousel">
      ${[1, 2, 3].map((n) => `<img src="/img/slide${n}.jpg" alt="" class="${n === 1 ? "on" : ""}" data-i="${n - 1}"/>`).join("")}
      <button class="arrow prev" id="carPrev" aria-label="Previous">‹</button>
      <button class="arrow next" id="carNext" aria-label="Next">›</button>
      <div class="dots">${[1, 2, 3].map((n) => `<i data-i="${n - 1}" class="${n === 1 ? "on" : ""}"></i>`).join("")}</div>
    </div>
    <form class="searchbar" id="searchForm">
      <input id="searchInput" type="search" placeholder="Search batches… try 'Arjuna', 'JEE', 'Physics'"/>
      <button class="btn" type="submit">🔍 Search</button>
      <button class="btn ghost" type="button" id="clearSearch" style="display:none">Clear</button>
    </form>
    <div id="todayBox"></div>
    <h2 class="page-title" id="gridTitle">Popular Batches</h2>
    <p class="page-sub" id="gridSub">Live &amp; recorded lectures with class notes and DPPs.</p>
    <div class="grid" id="batchGrid"></div>
    <div class="more-row"><button class="btn ghost" id="loadMore" style="display:none">Load more batches</button></div>
  `);
  $("#view").insertAdjacentHTML("afterbegin", ""); // no-op keep

  // carousel
  const imgs = $$("#carousel img");
  let ci = 0;
  const show = (n) => {
    ci = (n + imgs.length) % imgs.length;
    imgs.forEach((im, i) => im.classList.toggle("on", i === ci));
    $$("#carousel .dots i").forEach((d, i) => d.classList.toggle("on", i === ci));
  };
  clearInterval(carouselTimer);
  carouselTimer = setInterval(() => show(ci + 1), 4500);
  $("#carNext").onclick = () => show(ci + 1);
  $("#carPrev").onclick = () => show(ci - 1);
  $$("#carousel .dots i").forEach((d) => (d.onclick = () => show(Number(d.dataset.i))));

  const grid = $("#batchGrid");
  grid.innerHTML = `<div class="center-pad" style="grid-column:1/-1"><div class="spinner"></div><p>Loading batches…</p></div>`;

  async function renderPage(p, append) {
    const d = await apiJson(`/api/AllBatches?page=${p}`);
    if (token !== routeToken) return;
    if (!d || d.success === false || !Array.isArray(d.data)) throw new Error("Batch list unavailable — please retry.");
    homeState.page = d.currentPage || p;
    homeState.totalPages = d.totalPages || 1;
    if (!append) grid.innerHTML = "";
    grid.insertAdjacentHTML("beforeend", d.data.map(batchCard).join(""));
    $("#loadMore").style.display = homeState.page < homeState.totalPages ? "" : "none";
  }

  try {
    await renderPage(1, false);
  } catch (err) {
    if (token === routeToken) grid.innerHTML = `<div style="grid-column:1/-1">${loadErr(err.message)}</div>`;
  }

  $("#loadMore").onclick = async () => {
    const btn = $("#loadMore");
    btn.disabled = true; btn.textContent = "Loading…";
    try { await renderPage(homeState.page + 1, true); } catch (e) { toast(e.message); }
    btn.disabled = false; btn.textContent = "Load more batches";
  };

  // search
  $("#searchForm").onsubmit = async (e) => {
    e.preventDefault();
    const q = $("#searchInput").value.trim();
    if (!q) return;
    homeState.query = q;
    $("#clearSearch").style.display = "";
    $("#gridTitle").textContent = `Results for “${q}”`;
    $("#loadMore").style.display = "none";
    grid.innerHTML = `<div class="center-pad" style="grid-column:1/-1"><div class="spinner"></div><p>Searching…</p></div>`;
    try {
      const d = await apiJson(`/api/searchBatch?name=${encodeURIComponent(q)}`);
      if (token !== routeToken) return;
      const rows = (d && Array.isArray(d.data) && d.data) || [];
      grid.innerHTML = rows.length ? rows.map(batchCard).join("") : `<div class="empty" style="grid-column:1/-1"><div class="big">🔍</div>No batches found for “${esc(q)}”.<br/>Try “JEE”, “NEET” or “Arjuna”.</div>`;
    } catch (err) {
      if (token === routeToken) grid.innerHTML = `<div style="grid-column:1/-1">${loadErr(err.message)}</div>`;
    }
  };
  $("#clearSearch").onclick = () => route();

  // today's schedule widget (best-effort)
  (async () => {
    try {
      const d = await apiJson("/api/todays-schedule", { method: "POST", body: {}, tries: 2 });
      const rows = d && Array.isArray(d.data) ? d.data : [];
      const box = $("#todayBox");
      if (!box || token !== routeToken || !rows.length) return;
      box.innerHTML = `<h2 class="sect-title">📅 Today's Classes <span class="line"></span></h2><div class="list">` +
        rows.slice(0, 6).map((r) => {
          const vd = r.videoDetails || r.data?.videoDetails || {};
          const title = r.topic || vd.name || "Class";
          const teacher = (r.teachers && r.teachers[0]) || "";
          return `<div class="today-card"><div class="ico" style="width:46px;height:46px;border-radius:12px;background:var(--panel2);display:grid;place-items:center;font-size:20px">🎓</div>
            <div style="flex:1;min-width:0"><b>${esc(title)}</b><div style="color:var(--muted);font-size:13px">${esc(r.date ? fmtDate(r.date) : "")}${teacher ? " · " + esc(teacher) : ""}</div></div>
            ${r._id ? `<span class="tag-mini">Today</span>` : ""}</div>`;
        }).join("") + `</div>`;
    } catch { /* widget is optional */ }
  })();
}

/* ============================================================
   BATCH DETAIL — BatchInfo details → subjects
   ============================================================ */
async function pageBatch(batchId) {
  const token = ++routeToken;
  shell(loading("Loading batch…"));
  try {
    const d = await apiJson(`/api/BatchInfo?BatchId=${encodeURIComponent(batchId)}&Type=details`);
    if (token !== routeToken) return;
    if (!d || d.success === false || !d.data) throw new Error(d?.message || "Batch not found.");
    const b = d.data;
    const subjects = Array.isArray(b.subjects) ? b.subjects : [];
    const hero = fileUrl(b.previewImage) || b.iosPreviewImageUrl || "";
    const price = inr(b.fee?.amount || b.batchPrice);
    const mrp = inr(b.fee?.price);
    const teachers = subjects.flatMap((s) => (s.teacherIds || []).map((t) => `${t.firstName || ""} ${t.lastName || ""}`.trim())).filter(Boolean);
    const uniqTeachers = [...new Set(teachers)];

    shell(`
      ${crumbs([{ label: "Home", href: "/" }, { label: "Batches", href: "/study/batches" }, { label: b.batchName || b.name || "Batch" }])}
      <div class="batch-hero">
        ${hero ? `<div class="bg"><img src="${esc(hero)}" alt="" onerror="this.parentElement.remove()"/></div>` : ""}
        <div class="shade"></div>
        <div class="info">
          <span class="badge" style="position:static">${esc(b.language || b.type || "Batch")}</span>
          <h1>${esc(b.batchName || b.name)}</h1>
          ${b.byName ? `<p class="page-sub" style="margin-bottom:4px">${esc(b.byName)}</p>` : ""}
          <div class="chips">
            ${price ? `<span class="chip price">${price}${mrp && mrp !== price ? ` <s>${mrp}</s>` : ""}</span>` : `<span class="chip free">FREE</span>`}
            ${b.startDate ? `<span class="chip">Starts ${fmtDate(b.startDate)}</span>` : ""}
            ${b.endDate ? `<span class="chip">Ends ${fmtDate(b.endDate)}</span>` : ""}
            ${subjects.length ? `<span class="chip">${subjects.length} Subjects</span>` : ""}
            ${uniqTeachers.length ? `<span class="chip">👨‍🏫 ${esc(uniqTeachers.slice(0, 3).join(", "))}</span>` : ""}
          </div>
          <div style="display:flex;gap:10px;flex-wrap:wrap;margin-top:6px">
            <button class="btn" id="enrollBtn">★ Save to My Batches</button>
            ${subjects[0] ? `<a class="btn ghost" data-link href="${subjectHref(batchId, subjects[0])}">▶ Start Learning</a>` : ""}
          </div>
        </div>
      </div>
      <h2 class="sect-title">Subjects <span class="line"></span></h2>
      ${subjects.length ? `<div class="grid">${subjects.map((s) => subjectCard(batchId, s)).join("")}</div>`
        : `<div class="empty"><div class="big">📚</div>No subjects listed for this batch yet.</div>`}
      ${b.description ? `<h2 class="sect-title">About this batch <span class="line"></span></h2><div class="desc"><p>${esc(stripHtml(b.description)).slice(0, 1200)}</p></div>` : ""}
    `);

    $("#enrollBtn").onclick = () => {
      const mine = JSON.parse(localStorage.getItem("myBatches") || "[]");
      if (!mine.find((m) => m.id === batchId)) {
        mine.push({ id: batchId, name: b.batchName || b.name, img: hero });
        localStorage.setItem("myBatches", JSON.stringify(mine));
        toast("★ Saved to My Batches");
      } else toast("Already in My Batches");
    };
  } catch (err) {
    if (token === routeToken) shell(loadErr(err.message));
  }
}

function subjectHref(batchId, s) {
  const slug = s.slug || s._id;
  return `/study/batches/${encodeURIComponent(batchId)}/subjects/${encodeURIComponent(slug)}?${qs({ bsid: s._id, msub: s.subjectId })}`;
}

function subjectCard(batchId, s) {
  const img = fileUrl(s.imageId);
  const teacher = (s.teacherIds || [])[0];
  const tName = teacher ? `${teacher.firstName || ""} ${teacher.lastName || ""}`.trim() : "";
  return `<a class="card subject-card" data-link href="${subjectHref(batchId, s)}">
    <div class="thumb">${img ? `<img loading="lazy" src="${esc(img)}" alt="" onerror="this.remove()"/>` : ""}</div>
    <div class="meta">
      <h3>${esc(s.subject || s.name)}</h3>
      ${tName ? `<div class="stats"><span>👨‍🏫 ${esc(tName)}</span></div>` : ""}
      <div class="stats">
        ${s.lectureCount != null ? `<span>🎬 ${s.lectureCount} lectures</span>` : ""}
        ${s.tagCount != null ? `<span>📑 ${s.tagCount} chapters</span>` : ""}
      </div>
    </div></a>`;
}

/* ============================================================
   SUBJECT — SubjectInfo → chapters
   ============================================================ */
async function pageSubject(batchId, slug, params) {
  const token = ++routeToken;
  const bsid = params.get("bsid") || "";
  const msub = params.get("msub") || "";
  shell(loading("Loading chapters…"));
  try {
    // SubjectInfo needs SubjectId = msub (master subject id)
    const chapters = await apiPaged(
      (p) => `/api/SubjectInfo?BatchId=${encodeURIComponent(batchId)}&SubjectId=${encodeURIComponent(msub)}&page=${p}${bsid ? "&bsid=" + encodeURIComponent(bsid) : ""}`
    );
    if (token !== routeToken) return;
    if (!chapters.length) throw new Error("No chapters found for this subject yet.");

    const title = slug.replace(/-\d{6,}$/, "").replace(/-/g, " ").replace(/\b\w/g, (c) => c.toUpperCase());
    shell(`
      ${crumbs([{ label: "Home", href: "/" }, { label: "Batch", href: `/study/batches/${batchId}` }, { label: title }])}
      <h1 class="page-title">${esc(title)}</h1>
      <p class="page-sub">${chapters.length} chapters · tap a chapter to see lectures, notes &amp; exercises</p>
      <div style="margin:14px 0">
        <a class="btn ghost" data-link href="${chapterHref(batchId, slug, "all", null, params)}">🗂 All Contents — every chapter at once</a>
      </div>
      <div class="list">
        ${chapters.map((c) => `
          <a class="chapter" data-link href="${chapterHref(batchId, slug, c.slug || c._id, c, params)}">
            <div class="ico">${c.videos || c.lectureVideos ? "🎬" : c.notes ? "📄" : "📚"}</div>
            <div class="t"><h3>${esc(c.name)}</h3>
              <div class="stats">
                ${c.videos != null ? `<span>🎬 ${c.videos} videos</span>` : ""}
                ${c.notes != null ? `<span>📝 ${c.notes} notes</span>` : ""}
                ${c.exercises != null ? `<span>✍️ ${c.exercises} exercises</span>` : ""}
              </div></div>
            <div class="go">›</div>
          </a>`).join("")}
      </div>`);
  } catch (err) {
    if (token === routeToken) shell(loadErr(err.message));
  }
}

function chapterHref(batchId, subjectSlug, topicSlug, chapter, params) {
  const bsid = params?.get("bsid");
  const msub = params?.get("msub");
  const q = qs({ bsid, msub, tid: chapter?._id });
  return `/study/batches/${encodeURIComponent(batchId)}/subjects/${encodeURIComponent(subjectSlug)}/subject-topics/${encodeURIComponent(topicSlug)}${q ? "?" + q : ""}`;
}

/* ============================================================
   CHAPTER (subject-topics) — lectures / notes / exercises
   ============================================================ */
function lectureWatchUrl(ctx, item) {
  const vd = item.videoDetails || item.data?.videoDetails || {};
  const childId = vd._id || vd.id || item._id;
  const findKey = typeof vd.findKey === "string" && vd.findKey.trim() && vd.findKey.trim() !== childId ? vd.findKey.trim() : "";
  const videoUrl = vd.videoUrl || vd.embedCode || item.data?.url || "";
  return `/watch?${qs({
    batchId: ctx.batchId,
    SubjectId: ctx.msub,
    bsid: ctx.bsid,
    msub: ctx.msub,
    ChildId: childId,
    ScheduleId: item._id,
    altLectureId: item._id,
    findKey,
    Type: item.urlType || item.data?.urlType || "penpencilvdo",
    VideoUrl: videoUrl,
    isLocked: item.isLocked ? "true" : "false",
    title: item.topic || vd.name || "Lecture",
    thumb: vd.image || "",
    chapterId: ctx.topicId,
    date: item.date || "",
    duration: vd.duration || "",
  })}`;
}

function notesUrl(ctx, item, ct) {
  return `/notes?${qs({
    batchId: ctx.batchId, SubjectId: ctx.msub, bsid: ctx.bsid, msub: ctx.msub,
    chapterId: ctx.topicId, itemId: item._id, ct: ct || "NOTES",
    title: item.topic || "Notes",
  })}`;
}

function quizUrl(ctx, item) {
  const q = item.quiz || {};
  const ex = (item.exerciseIds || item.data?.exerciseIds || [])[0];
  const content = ex?.content?.[0];
  const details = content?.exerciseDetails || {};
  const att = (item.homeworkIds || item.data?.homeworkIds || [])[0]?.attachmentIds?.[0];
  const pdfUrl = q.pdfUrl || fileUrl(att) || "";
  return `/quiz?${qs({
    batchId: ctx.batchId,
    SubjectId: ctx.msub,
    ContentId: q.scheduleId || item._id,
    QuizId: q.quizId || content?.exerciseId || details._id || "",
    TopicId: q.topicId || ctx.topicId,
    Title: q.title || ex?.title || item.topic || "Practice Quiz",
    TotalQuestions: q.totalQuestions || details.totalQuestions || "",
    MaxDuration: q.maxDuration || details.maxDuration || "",
    TotalMarks: q.totalMarks || details.totalMarks || "",
    PdfUrl: pdfUrl,
    bsid: ctx.bsid,
  })}`;
}

function lectureRow(ctx, item) {
  const vd = item.videoDetails || item.data?.videoDetails || {};
  const thumb = vd.image || "";
  return `<a class="lec" data-link href="${lectureWatchUrl(ctx, item)}">
    <div class="lt">${thumb ? `<img loading="lazy" src="${esc(thumb)}" alt="" onerror="this.remove()"/>` : ""}
      <div class="play">▶</div>
      ${vd.duration ? `<span class="dur">${esc(vd.duration)}</span>` : ""}
    </div>
    <div class="lm">
      <h4>${esc(item.topic || vd.name || "Lecture")}</h4>
      <div class="m">
        <span>${item.date ? fmtDate(item.date) : ""}</span>
        <span class="tag-mini">${esc(item.urlType || "video")}</span>
        ${item.isLocked ? `<span class="lock">🔒 Locked preview stream available</span>` : `<span style="color:var(--ok)">▶ Watch now</span>`}
      </div>
    </div></a>`;
}

function noteFiles(item) {
  const src = item.homeworkIds || item.data?.homeworkIds || [];
  const out = [];
  src.forEach((hw) => {
    (hw.attachmentIds || []).forEach((a) => {
      const u = fileUrl(a);
      if (u) out.push({ url: u, name: a.name || hw.topic || hw.name || "Notes.pdf", topic: hw.topic || hw.note || "", tag: hw.note || "" });
    });
  });
  return out;
}

function noteRow(ctx, item, ct) {
  const files = noteFiles(item);
  const hw = (item.homeworkIds || item.data?.homeworkIds || [])[0] || {};
  const title = hw.topic || item.topic || files[0]?.name || "Study notes";
  const sol = hw.solutionVideoUrl || item.solutionVideoUrl || "";
  return `<div class="lec" data-goto="${notesUrl(ctx, item, ct)}" role="button" tabindex="0">
    <div class="lt" style="display:grid;place-items:center;font-size:34px;background:linear-gradient(135deg,#3a1530,#1a2340)">📄</div>
    <div class="lm">
      <h4>${esc(title)}</h4>
      <div class="m">
        <span>${item.date ? fmtDate(item.date) : ""}</span>
        <span class="tag-mini pdf">PDF</span>
        <span>${files.length} file${files.length === 1 ? "" : "s"}</span>
        ${(hw.note) ? `<span class="tag-mini">${esc(hw.note)}</span>` : ""}
        ${sol ? `<span class="tag-mini quiz">▶ Solution video</span>` : ""}
      </div>
    </div>
    <span class="btn sm">View</span></div>`;
}

function exerciseRow(ctx, item) {
  const q = item.quiz || {};
  const ex = (item.exerciseIds || item.data?.exerciseIds || [])[0];
  const title = q.title || ex?.title || item.topic || "Practice Quiz";
  return `<div class="lec" data-goto="${quizUrl(ctx, item)}" role="button" tabindex="0">
    <div class="lt" style="display:grid;place-items:center;font-size:34px;background:linear-gradient(135deg,#0d2f28,#1a2340)">✍️</div>
    <div class="lm">
      <h4>${esc(title)}</h4>
      <div class="m">
        <span class="tag-mini quiz">Quiz</span>
        ${q.totalQuestions ? `<span>${q.totalQuestions} questions</span>` : ""}
        ${q.totalMarks ? `<span>${q.totalMarks} marks</span>` : ""}
        ${q.maxDuration ? `<span>⏱ ${q.maxDuration} min</span>` : ""}
      </div>
    </div>
    <span class="btn sm">Start</span></div>`;
}

async function pageChapter(batchId, subjectSlug, topicSlug, params) {
  const token = ++routeToken;
  const bsid = params.get("bsid") || "";
  const msub = params.get("msub") || "";
  let topicId = params.get("tid") || "";

  shell(loading("Loading chapter…"));

  try {
    // Resolve tid if slug-only link (or "all")
    if (!topicId || topicSlug === "all") {
      const chapters = await apiPaged(
        (p) => `/api/SubjectInfo?BatchId=${encodeURIComponent(batchId)}&SubjectId=${encodeURIComponent(msub)}&page=${p}${bsid ? "&bsid=" + encodeURIComponent(bsid) : ""}`
      );
      if (token !== routeToken) return;
      if (topicSlug === "all") {
        const title = subjectSlug.replace(/-\d{6,}$/, "").replace(/-/g, " ");
        shell(`
          ${crumbs([{ label: "Home", href: "/" }, { label: "Batch", href: `/study/batches/${batchId}` }, { label: title }])}
          <h1 class="page-title">All Contents</h1>
          <p class="page-sub">Pick a chapter to open its lectures, notes &amp; exercises.</p>
          <div class="list">${chapters.map((c) => `
            <a class="chapter" data-link href="${chapterHref(batchId, subjectSlug, c.slug || c._id, c, params)}">
              <div class="ico">${c.videos ? "🎬" : c.notes ? "📄" : "📚"}</div>
              <div class="t"><h3>${esc(c.name)}</h3><div class="stats"><span>🎬 ${c.videos || 0}</span><span>📝 ${c.notes || 0}</span><span>✍️ ${c.exercises || 0}</span></div></div>
              <div class="go">›</div></a>`).join("")}</div>`);
        return;
      }
      const ch = chapters.find((c) => c.slug === topicSlug || c._id === topicSlug);
      topicId = ch?._id || topicSlug;
    }
    if (token !== routeToken) return;

    const ctx = { batchId, msub, bsid, topicId };
    const base = (ct, p) =>
      `/api/TopicInfo?BatchId=${encodeURIComponent(batchId)}&SubjectId=${encodeURIComponent(msub)}&TopicId=${encodeURIComponent(topicId)}&ContentType=${ct}&page=${p}${bsid ? "&bsid=" + encodeURIComponent(bsid) : ""}`;

    const fetchType = async (ct) => {
      try { return await apiPaged((p) => base(ct, p), 8); } catch { return []; }
    };

    const [lecA, notesA, dppA, exA] = await Promise.all([
      fetchType("LECTURE"),
      fetchType("NOTES"),
      fetchType("DPP_PDF"),
      fetchType("EXERCISES"),
    ]);
    if (token !== routeToken) return;

    let lectures = lecA;
    if (!lectures.length) lectures = await fetchType("LECTURES");
    const seen = new Set();
    const notes = [...notesA, ...dppA].filter((n) => (seen.has(n._id) ? false : (seen.add(n._id), true)));
    let exercises = exA;
    if (!exercises.length) exercises = await fetchType("DPP_QUIZ");

    const chapterTitle = (lectures[0] || notes[0] || exercises[0])?.data?.tags?.[0]?.name || topicSlug.replace(/-\d{6,}$/, "").replace(/-/g, " ");

    shell(`
      ${crumbs([
        { label: "Home", href: "/" },
        { label: "Batch", href: `/study/batches/${batchId}` },
        { label: "Subject", href: `/study/batches/${batchId}/subjects/${encodeURIComponent(subjectSlug)}?${qs({ bsid, msub })}` },
        { label: chapterTitle },
      ])}
      <h1 class="page-title">${esc(chapterTitle)}</h1>
      <p class="page-sub">🎬 ${lectures.length} lectures · 📝 ${notes.length} notes · ✍️ ${exercises.length} exercises</p>
      <div class="tabs" id="chapTabs">
        <button class="tab on" data-tab="videos">🎬 Lectures<span class="n">${lectures.length}</span></button>
        <button class="tab" data-tab="notes">📝 Notes<span class="n">${notes.length}</span></button>
        <button class="tab" data-tab="exercises">✍️ Exercises<span class="n">${exercises.length}</span></button>
      </div>
      <div id="tabBody"></div>
    `);

    const tabBody = $("#tabBody");
    const renderTab = (tab) => {
      $$("#chapTabs .tab").forEach((t) => t.classList.toggle("on", t.dataset.tab === tab));
      history.replaceState({}, "", location.pathname + location.search.split("#")[0]);
      if (tab === "videos") {
        tabBody.innerHTML = lectures.length
          ? `<div class="list">${lectures.map((it) => lectureRow(ctx, it)).join("")}</div>`
          : emptyBox("🎬", "No lectures in this chapter yet.");
      } else if (tab === "notes") {
        tabBody.innerHTML = notes.length
          ? `<div class="list">${notes.map((it) => noteRow(ctx, it, notesA.some((n) => n._id === it._id) ? "NOTES" : "DPP_PDF")).join("")}</div>`
          : emptyBox("📝", "No notes uploaded in this chapter yet.");
      } else {
        tabBody.innerHTML = exercises.length
          ? `<div class="list">${exercises.map((it) => exerciseRow(ctx, it)).join("")}</div>`
          : emptyBox("✍️", "No exercises in this chapter yet.");
      }
      $$("[data-goto]", tabBody).forEach((el) => {
        el.addEventListener("click", () => navigate(el.dataset.goto));
        el.addEventListener("keydown", (e) => { if (e.key === "Enter") navigate(el.dataset.goto); });
      });
    };
    $$("#chapTabs .tab").forEach((t) => (t.onclick = () => renderTab(t.dataset.tab)));
    const wanted = new URLSearchParams(location.search).get("tab");
    renderTab(["videos", "notes", "exercises"].includes(wanted) ? wanted : "videos");
  } catch (err) {
    if (token === routeToken) shell(loadErr(err.message));
  }
}

const emptyBox = (icon, msg) => `<div class="empty"><div class="big">${icon}</div>${esc(msg)}</div>`;

/* ============================================================
   WATCH — HLS/DASH/YouTube player via og-stream
   ============================================================ */
let vendorPromise = null;
function loadVendor(src, check) {
  if (check()) return Promise.resolve();
  if (!vendorPromise) vendorPromise = {};
  if (vendorPromise[src]) return vendorPromise[src];
  vendorPromise[src] = new Promise((res, rej) => {
    const s = document.createElement("script");
    s.src = src; s.onload = res; s.onerror = rej;
    document.head.appendChild(s);
  });
  return vendorPromise[src];
}

function youtubeIdFrom(...texts) {
  for (const t of texts) {
    if (!t) continue;
    const s = String(t);
    let m = s.match(/[?&]v=([\w-]{6,})/) || s.match(/youtu\.be\/([\w-]{6,})/) || s.match(/\/embed\/([\w-]{6,})/) || s.match(/\/vi\/([\w-]{6,})/) || s.match(/youtube\.com\/shorts\/([\w-]{6,})/);
    if (m) return m[1];
  }
  return "";
}

function ogStreamUrl(o) {
  const p = new URLSearchParams({
    batchId: o.batchId,
    subjectId: o.subjectId,
    videoId: o.childId,
    childId: o.childId,
    lectureId: o.altLectureId || o.scheduleId || o.childId,
    contentId: o.childId,
    scheduleId: o.scheduleId || o.childId,
  });
  if (o.bsid) p.set("bsid", o.bsid);
  if (o.msub) p.set("msub", o.msub);
  if (o.findKey && o.findKey !== o.childId) p.set("findKey", o.findKey);
  if (o.thumb) p.set("thumb", o.thumb);
  if (o.videoUrl) p.set("videoUrl", o.videoUrl);
  if (o.type) p.set("type", o.type);
  if (o.forceFresh) { p.set("nocache", "1"); p.set("t", String(Date.now())); }
  return "/api/og-stream?" + p.toString();
}

function detectType(url, hint) {
  const u = String(url || "").split("?")[0].toLowerCase();
  if (hint && ["hls", "dash", "mp4"].includes(hint)) return hint;
  if (u.endsWith(".mpd")) return "dash";
  if (u.endsWith(".m3u8")) return "hls";
  if (u.endsWith(".mp4") || u.endsWith(".webm")) return "mp4";
  if (String(url).includes("/api/m?")) return "hls"; // relay playlists are HLS
  return "hls";
}

async function pageWatch(params) {
  const token = ++routeToken;
  const g = (...names) => { for (const n of names) { const v = params.get(n); if (v) return v; } return ""; };
  const o = {
    batchId: g("batchId", "BatchId"),
    subjectId: g("SubjectId", "subjectId"),
    bsid: g("bsid", "batchSubjectId"),
    msub: g("msub"),
    childId: g("videoId", "VideoId", "ContentId", "ChildId", "childId", "contentId"),
    scheduleId: g("ScheduleId", "scheduleId") || g("altLectureId"),
    altLectureId: g("altLectureId"),
    findKey: g("findKey"),
    thumb: g("thumb"),
    videoUrl: g("VideoUrl", "videoUrl"),
    type: g("Type", "type"),
  };
  const title = g("title") || "Lecture";
  const chapterId = g("chapterId");
  const resumeAt = Number(params.get("resume") || 0);

  shell(`
    ${crumbs([
      { label: "Home", href: "/" },
      ...(o.batchId ? [{ label: "Batch", href: `/study/batches/${o.batchId}` }] : []),
      ...(o.batchId && o.msub ? [{ label: "Subject", href: `/study/batches/${o.batchId}/subjects/x?${qs({ bsid: o.bsid, msub: o.msub })}` }] : []),
      { label: title },
    ])}
    <div class="watch-layout">
      <div>
        <div class="player-card">
          <div class="player-stage" id="stage">
            <div class="loading" id="stageLoading"><div class="spinner"></div><p>Preparing lecture stream…</p></div>
            <button id="playOverlay" class="play-overlay" style="display:none" type="button">▶ Play lecture</button>
          </div>
          <div class="player-bar" id="playerBar" style="display:none">
            <select id="qualitySel" title="Quality"><option value="-1">Auto quality</option></select>
            <select id="speedSel" title="Speed">
              ${[0.5, 0.75, 1, 1.25, 1.5, 1.75, 2].map((s) => `<option value="${s}" ${s === 1 ? "selected" : ""}>${s}×</option>`).join("")}
            </select>
            <span class="grow"></span>
            <button class="pbtn" id="muteBtn" title="Sound on/off">🔊 Sound</button>
            <button class="pbtn" id="retryBtn" title="Reload stream">↻ Reload</button>
            <button class="pbtn" id="fsBtn" title="Fullscreen">⛶ Fullscreen</button>
          </div>
        </div>
        <div class="player-title">
          <h2>${esc(title)}</h2>
          <div class="m">
            ${g("date") ? `<span>📅 ${esc(fmtDate(g("date")))}</span>` : ""}
            ${g("duration") ? `<span>⏱ ${esc(g("duration"))}</span>` : ""}
            ${g("isLocked") === "true" ? `<span class="lock">🔒</span>` : ""}
            <span id="streamInfo"></span>
          </div>
        </div>
        <div id="watchDesc"></div>
      </div>
      <aside class="side-card">
        <div class="side-head">Up next in this chapter <span id="sideCount" style="color:var(--muted);font-size:12px"></span></div>
        <div class="side-list" id="sideList"><div class="center-pad" style="min-height:160px"><div class="spinner"></div></div></div>
      </aside>
    </div>
  `);

  const stage = $("#stage");
  const video = document.createElement("video");
  video.controls = true;
  video.playsInline = true;
  video.preload = "auto";
  // NOTE: no crossOrigin="anonymous" — streams are same-origin via our
  // proxy, and CORS-mode poster fetches fail on static.pw.live images.
  video.poster = o.thumb && !/ytimg|\/vi\//.test(o.thumb) ? o.thumb : "";
  const bar = $("#playerBar");
  const qSel = $("#qualitySel");
  const sSel = $("#speedSel");

  /* Big friendly play affordance: browsers block unmuted autoplay, so we
     start muted and offer a one-tap "Tap for sound" / "Play lecture". This
     also stops the confusing "click video = pause" native toggle. */
  const overlay = $("#playOverlay");
  const muteBtnEl = $("#muteBtn");
  const syncMuteBtn = () => { if (muteBtnEl) muteBtnEl.textContent = video.muted ? "🔇 Muted" : "🔊 Sound"; };
  video.addEventListener("volumechange", syncMuteBtn);
  const showOverlay = (mode) => {
    if (!overlay) return;
    overlay.style.display = "";
    overlay.classList.toggle("pill", mode === "pill");
    overlay.textContent = mode === "pill" ? "🔊 Tap for sound" : "▶ Play lecture";
  };
  const hideOverlay = () => { if (overlay) overlay.style.display = "none"; };
  if (overlay) overlay.onclick = () => {
    video.muted = false;
    hideOverlay();
    const p = video.play && video.play();
    if (p && p.catch) p.catch(() => showOverlay(video.paused ? "" : "pill"));
  };
  video.addEventListener("playing", () => { if (!video.muted) hideOverlay(); else showOverlay("pill"); });
  video.addEventListener("pause", () => { if (video.readyState >= 2) showOverlay(""); });

  const showError = (msg) => {
    if (token !== routeToken) return;
    hideOverlay();
    $("#stageLoading")?.remove();
    stage.querySelectorAll(".err").forEach((e) => e.remove());
    const d = document.createElement("div");
    d.className = "err";
    d.innerHTML = `<div style="font-size:36px">⚠</div><p style="max-width:480px">${esc(msg)}</p>
      <div style="display:flex;gap:10px;flex-wrap:wrap;justify-content:center">
        <button class="btn sm" id="errRetry">↻ Retry stream</button>
        ${o.thumb ? `<button class="btn sm ghost" id="errThumb">Use thumbnail page</button>` : ""}
      </div>`;
    stage.appendChild(d);
    d.querySelector("#errRetry").onclick = () => play(true);
  };

  const setStageVideo = () => {
    stage.querySelectorAll("video,iframe,.err").forEach((e) => e.remove());
    stage.appendChild(video);
  };

  async function playStream(url, type, clearKeys) {
    // returns true if playback started-ish
    setStageVideo();
    hideOverlay();
    $("#stageLoading")?.remove();
    bar.style.display = "";
    const info = $("#streamInfo");
    if (info) info.textContent = `· ${type.toUpperCase()} stream`;
    stage.querySelectorAll(".loading").forEach((e) => e.remove());
    const loadingEl = document.createElement("div");
    loadingEl.className = "loading";
    loadingEl.innerHTML = `<div class="spinner"></div><p>Loading video…</p>`;
    stage.appendChild(loadingEl);

    // resume position
    let resume = resumeAt;
    if (!resume) {
      try { resume = Number(localStorage.getItem("resume:" + o.childId) || 0); } catch {}
    }
    video.addEventListener("loadedmetadata", function onMeta() {
      video.removeEventListener("loadedmetadata", onMeta);
      if (resume > 5 && resume < (video.duration || 1e9) - 10) {
        try { video.currentTime = resume; } catch {}
        toast(`Resumed at ${Math.floor(resume / 60)}:${String(Math.floor(resume % 60)).padStart(2, "0")}`);
      }
    });
    let saveT = 0;
    video.addEventListener("timeupdate", () => {
      const now = Date.now();
      if (now - saveT > 5000 && video.currentTime > 5) {
        saveT = now;
        try { localStorage.setItem("resume:" + o.childId, String(Math.floor(video.currentTime))); } catch {}
      }
    });

    const tryPlay = () => {
      const p = video.play && video.play();
      if (p && p.catch) p.catch(() => {
        video.muted = true; syncMuteBtn();
        const p2 = video.play && video.play();
        if (p2 && p2.catch) p2.catch(() => showOverlay(""));
      });
    };
    video.addEventListener("playing", () => loadingEl.remove(), { once: true });
    video.addEventListener("canplay", () => loadingEl.remove(), { once: true });

    try {
      if (type === "hls") {
        if (video.canPlayType("application/vnd.apple.mpegurl")) {
          video.src = url;
          tryPlay();
        } else {
          await loadVendor("/vendor/hls.min.js", () => window.Hls);
          if (token !== routeToken) return false;
          const hls = new Hls({
            enableWorker: true,
            backBufferLength: 90,
            startLevel: -1,
          });
          playerCleanup = () => { try { hls.destroy(); } catch {} };
          hls.on(Hls.Events.MANIFEST_PARSED, (_e, data) => {
            qSel.innerHTML = `<option value="-1">Auto quality</option>` + data.levels.map((l, i) =>
              `<option value="${i}">${l.height ? l.height + "p" : "Level " + (i + 1)}${l.bitrate ? " · " + Math.round(l.bitrate / 1000) + " kbps" : ""}</option>`).join("");
          });
          hls.on(Hls.Events.ERROR, (_e, data) => {
            if (!data.fatal) return;
            if (data.type === Hls.ErrorTypes.NETWORK_ERROR) hls.startLoad();
            else if (data.type === Hls.ErrorTypes.MEDIA_ERROR) hls.recoverMediaError();
          });
          hls.loadSource(url);
          hls.attachMedia(video);
          tryPlay();
        }
      } else if (type === "dash") {
        await loadVendor("/vendor/dash.all.min.js", () => window.dashjs);
        if (token !== routeToken) return false;
        const player = window.dashjs.MediaPlayer().create();
        playerCleanup = () => { try { player.destroy(); } catch {} };
        player.initialize(video, url, true);
        player.on(window.dashjs.MediaPlayer.events.QUALITY_CHANGE_RENDERED, () => {});
        player.on(window.dashjs.MediaPlayer.events.FRAGMENT_LOADING_COMPLETED, () => loadingEl.remove());
        const rates = player.getBitrateInfoListFor("video") || [];
        if (rates.length) {
          qSel.innerHTML = `<option value="-1">Auto quality</option>` + rates.map((r, i) =>
            `<option value="${i}">${r.height ? r.height + "p" : (Math.round((r.bitrate || 0) / 1000) + " kbps")}</option>`).reverse().join("");
        }
        qSel.onchange = () => {
          const v = Number(qSel.value);
          if (v < 0) { player.setAutoSwitchQualityFor("video", true); }
          else { player.setAutoSwitchQualityFor("video", false); player.setQualityFor("video", v); }
        };
        if (clearKeys && typeof clearKeys === "object") {
          try { player.setProtectionData({ "org.w3.clearkey": { clearkeys: clearKeys } }); } catch {}
        }
        tryPlay();
      } else {
        video.src = url;
        tryPlay();
      }
      return true;
    } catch (err) {
      console.error(err);
      return false;
    }
  }

  async function playYouTube(ytId) {
    stage.querySelectorAll("video,iframe,.err,.loading").forEach((e) => e.remove());
    hideOverlay();
    bar.style.display = "";
    const iframe = document.createElement("iframe");
    iframe.src = `https://www.youtube-nocookie.com/embed/${encodeURIComponent(ytId)}?rel=0&modestbranding=1&playsinline=1`;
    iframe.allow = "accelerometer; autoplay; encrypted-media; picture-in-picture; fullscreen";
    iframe.allowFullscreen = true;
    iframe.title = title;
    stage.appendChild(iframe);
    const info = $("#streamInfo");
    if (info) info.textContent = "· YouTube";
    // quality/speed controls don't apply to iframe embeds
    qSel.innerHTML = `<option value="-1">YouTube player</option>`;
    sSel.onchange = () => {};
    loadingElCleanup();
  }
  function loadingElCleanup() { $("#stageLoading")?.remove(); }

  async function resolveAndPlay(forceFresh) {
    if (token !== routeToken) return;
    // YouTube fast-path
    const ytId = (o.type === "youtube" || /youtube|youtu\.be/i.test(o.videoUrl || "") || /ytimg\.com\/vi\//.test(o.thumb || ""))
      ? youtubeIdFrom(o.videoUrl, o.thumb)
      : "";
    if (ytId) { playYouTube(ytId); loadSideList(); return; }

    showLoading();
    let lastMsg = "";
    try {
      const data = await apiJson(ogStreamUrl({ ...o, forceFresh }), { tries: 2 });
      if (token !== routeToken) return;
      if (data && data.success && (data.streamUrl || data.url || (data.formats && (data.formats.hls || data.formats.dash || data.formats.mp4)))) {
        const candidates = [];
        const push = (u, t, ck) => { if (u && !candidates.find((c) => c.url === u)) candidates.push({ url: u, type: detectType(u, t), clearKeys: ck || null }); };
        push(data.streamUrl || data.url, data.streamType, data.clearKeys);
        if (data.formats) { push(data.formats.hls, "hls"); push(data.formats.dash, "dash", data.clearKeys); push(data.formats.mp4, "mp4"); }
        for (const c of candidates) {
          const ok = await playStream(c.url, c.type, c.clearKeys);
          if (ok && token === routeToken) { loadSideList(); return; }
        }
        lastMsg = "Stream returned but couldn't be played in this browser.";
      } else {
        lastMsg = (data && data.message) || "This lecture doesn't expose a direct stream right now.";
      }
    } catch (err) {
      lastMsg = err.message || "Stream request failed.";
    }
    if (token !== routeToken) return;

    // Fallback 1: Schedule endpoint (may reveal YouTube/direct url + real title)
    try {
      const sch = await apiJson(`/api/Schedule?BatchId=${encodeURIComponent(o.batchId)}&SubjectId=${encodeURIComponent(o.subjectId)}&ContentId=${encodeURIComponent(o.scheduleId || o.childId)}${o.bsid ? "&bsid=" + encodeURIComponent(o.bsid) : ""}`, { tries: 2 });
      if (token === routeToken && sch && sch.success !== false) {
        const d = sch.data || sch;
        const cand = d.url || d.streamUrl || d.videoDetails?.videoUrl || "";
        const yid = youtubeIdFrom(cand, d.videoDetails?.image, sch.isYoutube ? cand : "");
        if (yid || sch.isYoutube || sch.streamType === "youtube") {
          const id2 = yid || youtubeIdFrom(cand);
          if (id2) { playYouTube(id2); loadSideList(); return; }
        }
        if (cand && /\.(mpd|m3u8|mp4)(\?|$)/i.test(cand)) {
          if (await playStream(cand, detectType(cand), null)) { loadSideList(); return; }
        }
        const t2 = d.topic || d.videoDetails?.name;
        if (t2 && title === "Lecture") { const h = $(".player-title h2"); if (h) h.textContent = t2; }
      }
    } catch { /* fall through */ }
    if (token !== routeToken) return;

    // Fallback 2: direct VideoUrl from the lesson link
    const yid2 = youtubeIdFrom(o.videoUrl, o.thumb);
    if (yid2 && (o.type === "youtube" || /youtube|youtu|ytimg/i.test((o.videoUrl || "") + o.thumb))) {
      playYouTube(yid2); loadSideList(); return;
    }
    if (o.videoUrl && /^https?:/i.test(o.videoUrl) && /\.(mpd|m3u8|mp4)(\?|$)/i.test(o.videoUrl)) {
      if (await playStream(o.videoUrl, detectType(o.videoUrl), null)) { loadSideList(); return; }
    }

    showError(`${lastMsg} Tap Retry — we also auto-retry for a while. New lectures can take a few minutes to become available at the source, then they play here automatically.`);
  }

  function showLoading() {
    stage.querySelectorAll(".err").forEach((e) => e.remove());
    if (!$("#stageLoading")) {
      const d = document.createElement("div");
      d.className = "loading"; d.id = "stageLoading";
      d.innerHTML = `<div class="spinner"></div><p>Preparing lecture stream…</p>`;
      stage.appendChild(d);
    }
  }

  async function play(forceFresh) {
    if (playerCleanup) { try { playerCleanup(); } catch {} playerCleanup = null; }
    await resolveAndPlay(forceFresh);
  }

  // controls
  sSel.onchange = () => { if ("playbackRate" in video) video.playbackRate = Number(sSel.value); };
  $("#muteBtn").onclick = () => {
    video.muted = !video.muted;
    $("#muteBtn").textContent = video.muted ? "🔇 Muted" : "🔊 Sound";
    if (!video.muted) video.play && video.play().catch(() => {});
  };
  $("#retryBtn").onclick = () => play(true);
  $("#fsBtn").onclick = () => {
    const el = stage;
    if (document.fullscreenElement) document.exitFullscreen().catch(() => {});
    else if (el.requestFullscreen) el.requestFullscreen().catch(() => toast("Fullscreen blocked by embed host"));
  };
  // side list (chapter lectures)
  async function loadSideList() {
    if (!chapterId || !o.batchId) { const sl = $("#sideList"); if (sl) sl.innerHTML = `<div class="empty" style="padding:20px">Open this lecture from its chapter page to see the full playlist.</div>`; return; }
    try {
      const rows = await apiPaged((p) =>
        `/api/TopicInfo?BatchId=${encodeURIComponent(o.batchId)}&SubjectId=${encodeURIComponent(o.subjectId)}&TopicId=${encodeURIComponent(chapterId)}&ContentType=LECTURE&page=${p}${o.bsid ? "&bsid=" + encodeURIComponent(o.bsid) : ""}`, 6);
      if (token !== routeToken) return;
      const ctx = { batchId: o.batchId, msub: o.msub || o.subjectId, bsid: o.bsid, topicId: chapterId };
      const sl = $("#sideList");
      $("#sideCount").textContent = rows.length ? `${rows.length} lectures` : "";
      sl.innerHTML = rows.length ? rows.map((it, i) => {
        const vd = it.videoDetails || it.data?.videoDetails || {};
        const on = (it._id === o.scheduleId || (vd._id && vd._id === o.childId)) ? " on" : "";
        return `<div class="side-item${on}" data-goto="${lectureWatchUrl(ctx, it)}">
          <span class="n">${i + 1}</span>
          <span class="st"><b>${esc(it.topic || vd.name || "Lecture")}</b><i>${vd.duration || ""}${it.isLocked ? " · 🔒" : ""}</i></span></div>`;
      }).join("") : `<div class="empty" style="padding:20px">No other lectures here.</div>`;
      $$("[data-goto]", sl).forEach((el) => el.addEventListener("click", () => navigate(el.dataset.goto)));
      const cur = $(".side-item.on", sl);
      if (cur) cur.scrollIntoView({ block: "center" });
    } catch {
      const sl = $("#sideList");
      if (sl && token === routeToken) sl.innerHTML = `<div class="empty" style="padding:20px">Playlist unavailable right now.</div>`;
    }
  }

  play(false);
  loadSideList();
}

/* ============================================================
   NOTES — PDF viewer (/api/pdf relay)
   ============================================================ */
async function pageNotes(params) {
  const token = ++routeToken;
  const g = (...n) => { for (const x of n) { const v = params.get(x); if (v) return v; } return ""; };
  const batchId = g("batchId", "BatchId");
  const subjectId = g("SubjectId", "subjectId");
  const bsid = g("bsid");
  const chapterId = g("chapterId", "TopicId", "topicId");
  const itemId = g("itemId");
  const ct = g("ct", "ContentType") || "NOTES";
  const pageTitle = g("title") || "Notes";

  shell(`
    ${crumbs([{ label: "Home", href: "/" }, ...(batchId ? [{ label: "Batch", href: `/study/batches/${batchId}` }] : []), { label: pageTitle }])}
    <h1 class="page-title">📝 Notes</h1>
    <p class="page-sub">${esc(pageTitle)}</p>
    <div class="notes-layout">
      <div class="file-list"><div class="h">Files in this note</div><div id="fileList"><div class="center-pad" style="min-height:140px"><div class="spinner"></div></div></div></div>
      <div>
        <div class="pdf-toolbar">
          <span class="name" id="pdfName">Select a file</span>
          <a class="btn sm ghost" id="openPdf" href="#" target="_blank" rel="noopener" style="display:none">↗ Open PDF</a>
          <a class="btn sm" id="dlPdf" href="#" style="display:none">⬇ Download</a>
        </div>
        <div id="pdfWrap"><div class="empty"><div class="big">📄</div>Pick a file on the left to view it here.</div></div>
      </div>
    </div>
  `);

  try {
    const types = ct === "DPP_PDF" ? ["DPP_PDF", "NOTES"] : ["NOTES", "DPP_PDF"];
    let item = null;
    for (const t of types) {
      const rows = await apiPaged((p) =>
        `/api/TopicInfo?BatchId=${encodeURIComponent(batchId)}&SubjectId=${encodeURIComponent(subjectId)}&TopicId=${encodeURIComponent(chapterId)}&ContentType=${t}&page=${p}${bsid ? "&bsid=" + encodeURIComponent(bsid) : ""}`, 6);
      if (token !== routeToken) return;
      item = rows.find((r) => r._id === itemId);
      if (item) break;
      if (!item && rows.length && !itemId) { item = rows[0]; break; }
    }
    if (!item) throw new Error("That note couldn't be found in this chapter.");

    const files = noteFiles(item);
    const hw = (item.homeworkIds || item.data?.homeworkIds || [])[0] || {};
    const solUrl = hw.solutionVideoUrl || item.solutionVideoUrl || "";
    const solType = hw.solutionVideoType || "";

    if (!files.length) {
      $("#fileList").innerHTML = `<div class="empty" style="padding:20px">No PDF attachments on this note yet.</div>`;
      $("#pdfWrap").innerHTML = emptyBox("📄", "No PDF file is attached to this note.");
      return;
    }

    const list = $("#fileList");
    list.innerHTML = files.map((f, i) => `
      <div class="file-item ${i === 0 ? "on" : ""}" data-i="${i}" tabindex="0" role="button">
        <span class="ic">📕</span>
        <span><b>${esc(f.name)}</b><span>${esc(f.topic || f.tag || "PDF")}</span></span>
      </div>`).join("") +
      (solUrl ? `<div class="file-item" id="solItem" style="cursor:pointer"><span class="ic">🎬</span><span><b>Solution video</b><span>${esc(solType || "Watch")}</span></span></div>` : "");

    const openPdf = $("#openPdf"), dlPdf = $("#dlPdf"), pdfName = $("#pdfName"), pdfWrap = $("#pdfWrap");
    const showFile = (i) => {
      const f = files[i];
      if (!f) return;
      $$(".file-item", list).forEach((el) => el.classList.toggle("on", Number(el.dataset.i) === i));
      pdfName.textContent = f.name;
      const proxied = pdfProxy(f.url);
      openPdf.href = proxied; openPdf.style.display = "";
      dlPdf.href = proxied; dlPdf.style.display = ""; dlPdf.setAttribute("download", f.name);
      pdfWrap.innerHTML = `<iframe class="pdf-frame" title="${esc(f.name)}" src="${esc(proxied)}"></iframe>
        <p style="color:var(--muted);font-size:13px;margin-top:8px">If the preview stays blank in your browser/iframe host, use <b>↗ Open PDF</b> or <b>⬇ Download</b> above — the file itself is served correctly.</p>`;
    };
    $$(".file-item[data-i]", list).forEach((el) => {
      el.addEventListener("click", () => showFile(Number(el.dataset.i)));
      el.addEventListener("keydown", (e) => { if (e.key === "Enter") showFile(Number(el.dataset.i)); });
    });
    const sol = $("#solItem");
    if (sol) sol.onclick = () => {
      const yid = youtubeIdFrom(solUrl);
      if (yid) navigate(`/watch?${qs({ title: "Solution video", Type: "youtube", VideoUrl: solUrl })}`);
      else window.open(solUrl, "_blank", "noopener");
    };
    showFile(0);
  } catch (err) {
    if (token === routeToken) {
      const fl = $("#fileList"); if (fl) fl.innerHTML = "";
      $("#pdfWrap").innerHTML = loadErr(err.message);
    }
  }
}

/* ============================================================
   QUIZ — QuizInfo (real MCQ or OMR/PDF mode)
   ============================================================ */
async function pageQuiz(params) {
  const token = ++routeToken;
  const g = (...n) => { for (const x of n) { const v = params.get(x); if (v) return v; } return ""; };
  const batchId = g("batchId", "BatchId");
  const subjectId = g("SubjectId", "subjectId");
  const bsid = g("bsid");
  const p = new URLSearchParams({
    BatchId: batchId, SubjectId: subjectId,
  });
  if (bsid) p.set("bsid", bsid);
  if (g("ContentId")) p.set("ContentId", g("ContentId"));
  if (g("QuizId")) p.set("QuizId", g("QuizId"));
  if (g("TopicId")) p.set("TopicId", g("TopicId"));
  if (g("Title")) p.set("Title", g("Title"));
  if (g("TotalQuestions")) p.set("TotalQuestions", g("TotalQuestions"));
  if (g("MaxDuration")) p.set("MaxDuration", g("MaxDuration"));
  if (g("TotalMarks")) p.set("TotalMarks", g("TotalMarks"));
  if (g("PdfUrl")) p.set("PdfUrl", g("PdfUrl"));

  shell(loading("Loading quiz…"));
  let quiz;
  try {
    quiz = await apiJson("/api/QuizInfo?" + p.toString());
    if (token !== routeToken) return;
    if (!quiz || quiz.success === false) throw new Error(quiz?.message || "Quiz couldn't be loaded.");
  } catch (err) {
    if (token === routeToken) shell(loadErr(err.message));
    return;
  }

  const questions = Array.isArray(quiz.questions) ? quiz.questions : [];
  const pdfUrl = quiz.pdfUrl || g("PdfUrl") || "";
  const placeholder = questions.length && questions.every((q) => q.isOmrPlaceholder || /^Question \d+$/i.test((q.text || "").trim()));
  const isOmr = !!quiz.isOmrMode || placeholder;
  const totalQ = quiz.totalQuestions || questions.length;
  const durationMin = Number(quiz.maxDuration || g("MaxDuration") || 30) || 30;

  shell(`
    ${crumbs([{ label: "Home", href: "/" }, ...(batchId ? [{ label: "Batch", href: `/study/batches/${batchId}` }] : []), { label: quiz.title || g("Title") || "Quiz" }])}
    <div class="quiz-wrap">
      <div class="quiz-head">
        <div><b style="font-family:var(--font2);font-size:17px">${esc(quiz.title || g("Title") || "Practice Quiz")}</b>
          <div style="color:var(--muted);font-size:13px">${totalQ} questions · ${quiz.totalMarks || g("TotalMarks") || "—"} marks · ${isOmr ? "OMR sheet mode (see PDF)" : "MCQ mode"}</div></div>
        <div class="timer" id="qTimer">⏱ ${durationMin}:00</div>
      </div>
      ${isOmr && pdfUrl ? `
        <div class="q-card" style="margin-bottom:16px;padding:12px">
          <div style="display:flex;gap:10px;align-items:center;margin-bottom:10px;flex-wrap:wrap">
            <b>📄 Question paper</b><span style="flex:1"></span>
            <a class="btn sm ghost" href="${esc(pdfProxy(pdfUrl))}" target="_blank" rel="noopener">↗ Open PDF</a>
            <a class="btn sm" href="${esc(pdfProxy(pdfUrl))}" download>⬇ Download</a>
          </div>
          <iframe class="pdf-frame" style="height:520px" src="${esc(pdfProxy(pdfUrl))}" title="Question paper"></iframe>
          <p style="color:var(--muted);font-size:13px;margin:8px 2px 0">Read each question from the paper, then mark your answer bubble below.</p>
        </div>` : ""}
      <div id="qBody"></div>
      <div class="dots-row" id="qDots"></div>
    </div>
  `);

  const answers = {}; // idx -> option id/label
  let cur = 0;
  let submitted = false;

  // timer
  let remain = durationMin * 60;
  const timerEl = $("#qTimer");
  const timer = setInterval(() => {
    if (token !== routeToken) { clearInterval(timer); return; }
    remain--;
    if (timerEl) timerEl.textContent = `⏱ ${Math.floor(Math.max(remain, 0) / 60)}:${String(Math.max(remain, 0) % 60).padStart(2, "0")}`;
    if (remain <= 0) { clearInterval(timer); if (!submitted) submit(true); }
  }, 1000);

  const hasKey = questions.some((q) => (q.options || []).some((op) => op.isCorrect || op.correct));
  const keyFor = (q) => {
    const op = (q.options || []).find((o) => o.isCorrect || o.correct);
    return op ? String(op.id ?? op.option ?? op._id) : null;
  };

  function renderDots() {
    $("#qDots").innerHTML = questions.map((q, i) =>
      `<i data-i="${i}" class="${answers[i] !== undefined ? "done" : ""} ${i === cur && !isOmr ? "cur" : ""}">${q.questionNumber || i + 1}</i>`).join("");
    $$("#qDots i").forEach((d) => (d.onclick = () => { cur = Number(d.dataset.i); renderQ(); }));
  }

  function renderQ() {
    const body = $("#qBody");
    if (submitted) return renderResult();
    if (isOmr) {
      body.innerHTML = questions.length ? `
        <div class="q-card">
          <h3>OMR answer bubbles</h3>
          <p style="color:var(--muted);font-size:13.5px">Mark one bubble per question, then submit. Answers are checked against the paper's solution key in your notes.</p>
          ${questions.map((q, i) => `
            <div style="display:flex;gap:10px;align-items:center;padding:9px 0;border-bottom:1px solid var(--border)">
              <span style="font-family:var(--mono);min-width:34px">Q${q.questionNumber || i + 1}</span>
              ${(q.options || []).map((op) => {
                const val = String(op.id ?? op.option ?? op._id ?? op.label);
                const lbl = String(op.option ?? op.id ?? op.label ?? "").replace(/^Option\s*/i, "") || val;
                return `<button type="button" class="btn sm ${answers[i] === val ? "" : "ghost"}" data-q="${i}" data-v="${esc(val)}" style="min-width:44px">${esc(lbl)}</button>`;
              }).join("")}
            </div>`).join("")}
          <div class="quiz-nav"><span style="color:var(--muted);font-size:13px">Attempted: ${Object.keys(answers).length}/${questions.length}</span>
            <button class="btn" id="qSubmit">Submit OMR sheet</button></div>
        </div>` : emptyBox("✍️", "No questions were returned for this quiz.");
      $$("[data-v]", body).forEach((b) => (b.onclick = () => { answers[Number(b.dataset.q)] = b.dataset.v; renderQ(); renderDots(); }));
      const sb = $("#qSubmit"); if (sb) sb.onclick = () => submit(false);
      return;
    }
    const q = questions[cur];
    if (!q) { body.innerHTML = emptyBox("✍️", "No questions were returned for this quiz."); return; }
    body.innerHTML = `
      <div class="q-card">
        <div class="q-num">Question ${q.questionNumber || cur + 1} of ${questions.length}${q.marks ? ` · +${q.marks}` : ""}${q.negativeMarks ? ` · −${q.negativeMarks}` : ""}</div>
        <p class="q-text">${esc(q.text || "")}</p>
        ${(q.options || []).map((op) => {
          const val = String(op.id ?? op.option ?? op._id ?? op.label);
          const lbl = String(op.label || op.option || val);
          return `<div class="opt ${answers[cur] === val ? "sel" : ""}" data-v="${esc(val)}" tabindex="0" role="radio" aria-checked="${answers[cur] === val}">
            <span class="k">${esc(lbl.length <= 8 ? lbl : lbl.replace(/^Option\s*/i, ""))}.</span><span>${esc(op.text || lbl)}</span></div>`;
        }).join("")}
        <div class="quiz-nav">
          <button class="btn ghost" id="qPrev" ${cur === 0 ? "disabled" : ""}>← Previous</button>
          <span style="color:var(--muted);font-size:13px">${Object.keys(answers).length}/${questions.length} answered</span>
          ${cur < questions.length - 1
            ? `<button class="btn" id="qNext">Next →</button>`
            : `<button class="btn" id="qSubmit">Submit quiz</button>`}
        </div>
      </div>`;
    $$(".opt", body).forEach((el) => {
      el.onclick = () => { answers[cur] = el.dataset.v; renderQ(); renderDots(); };
      el.onkeydown = (e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); el.onclick(); } };
    });
    const prev = $("#qPrev"), next = $("#qNext"), sub = $("#qSubmit");
    if (prev) prev.onclick = () => { cur--; renderQ(); renderDots(); };
    if (next) next.onclick = () => { cur++; renderQ(); renderDots(); };
    if (sub) sub.onclick = () => submit(false);
  }

  function submit(auto) {
    submitted = true;
    clearInterval(timer);
    renderResult(auto);
    window.scrollTo({ top: 0, behavior: "smooth" });
  }

  function renderResult(auto) {
    const attempted = Object.keys(answers).length;
    let scoreHtml = "";
    if (!isOmr && hasKey) {
      let score = 0, max = 0;
      questions.forEach((q, i) => {
        const m = Number(q.marks || 1);
        max += m;
        if (answers[i] !== undefined && keyFor(q) !== null) {
          if (String(answers[i]) === keyFor(q)) score += m;
          else score -= Number(q.negativeMarks || 0);
        }
      });
      scoreHtml = `<div class="big">${score} / ${max}</div>`;
    } else {
      scoreHtml = `<div class="big">${attempted}<span style="font-size:22px;color:var(--muted)">/${questions.length}</span></div>
        <p style="color:var(--muted)">questions attempted${isOmr ? " (OMR bubbles marked)" : ""}</p>`;
    }
    $("#qBody").innerHTML = `
      <div class="q-card qresult">
        <div style="font-size:38px">${attempted && (hasKey ? false : true) ? "✅" : "🏁"}</div>
        <h3 style="font-family:var(--font2)">${auto ? "Time's up — auto-submitted" : "Submitted!"}</h3>
        ${scoreHtml}
        ${isOmr ? `<p style="color:var(--muted);max-width:520px;margin:10px auto 0">This DPP runs in OMR mode: the portal returns the question paper PDF instead of question text, so there's no built-in answer key to auto-check. Verify with the solution PDF in Notes, or re-open the paper above.</p>` : ""}
        ${!isOmr && !hasKey ? `<p style="color:var(--muted)">Your answers are saved below for review.</p>` : ""}
        <div style="margin-top:16px">${batchId ? `<a class="btn" data-link href="/study/batches/${batchId}">Back to batch</a>` : `<a class="btn" data-link href="/">Home</a>`}
        <button class="btn ghost" onclick="route()">↻ Retake</button></div>
      </div>
      <div class="q-card" style="margin-top:16px">
        <h3>Your answers</h3>
        ${questions.map((q, i) => {
          const chosen = answers[i];
          const opt = (q.options || []).find((o) => String(o.id ?? o.option ?? o._id) === String(chosen));
          const lbl = opt ? String(opt.label || opt.option || chosen) : "—";
          const correct = hasKey && chosen !== undefined && keyFor(q) !== null ? String(chosen) === keyFor(q) : null;
          return `<div style="display:flex;gap:10px;padding:9px 0;border-bottom:1px solid var(--border);align-items:flex-start">
            <span style="font-family:var(--mono);min-width:34px">Q${q.questionNumber || i + 1}</span>
            <span style="flex:1">${correct === true ? "✅" : correct === false ? "❌" : "•"} ${esc(lbl)}${opt?.text && opt.text !== lbl ? " — " + esc(opt.text) : ""}</span></div>`;
        }).join("")}
      </div>`;
    renderDots();
  }

  renderQ();
  renderDots();
}

/* ============================================================
   MY BATCHES + CONTACT + 404
   ============================================================ */
async function pageMyBatches() {
  ++routeToken;
  let mine = [];
  try { mine = JSON.parse(localStorage.getItem("myBatches") || "[]"); } catch {}
  shell(`
    <h1 class="page-title">My Batches</h1>
    <p class="page-sub">Batches you save from their batch page live here (on this device).</p>
    ${mine.length ? `<div class="grid">${mine.map((m) => `
      <article class="card"><div class="card-img">${m.img ? `<img src="${esc(m.img)}" alt="" onerror="this.remove()"/>` : ""}</div>
      <div class="card-body"><h3>${esc(m.name || m.id)}</h3>
      <a class="btn block" data-link href="/study/batches/${encodeURIComponent(m.id)}">Open batch</a></div></article>`).join("")}</div>`
      : `<div class="empty"><div class="big">★</div>You haven't saved any batches yet.<br/><br/><a class="btn" data-link href="/study/batches">Browse batches</a></div>`}
  `);
}

function pageContact() {
  ++routeToken;
  shell(`
    <h1 class="page-title">Contact</h1>
    <p class="page-sub">Questions about a batch, lecture or note?</p>
    <div class="grid" style="grid-template-columns:repeat(auto-fill,minmax(260px,1fr))">
      <div class="card"><div class="card-body"><h3>✉️ Email</h3><p class="sub">zarsagency@gmail.com</p>
        <a class="btn block" href="mailto:zarsagency@gmail.com">Write to us</a></div></div>
      <div class="card"><div class="card-body"><h3>✈️ Telegram</h3><p class="sub">Announcements &amp; new batches</p>
        <a class="btn block" href="https://t.me/+Rojo9L3iKTpkMjhl" target="_blank" rel="noopener">Join channel</a></div></div>
      <div class="card"><div class="card-body"><h3>🎬 YouTube</h3><p class="sub">Free lectures &amp; updates</p>
        <a class="btn block" href="https://www.youtube.com" target="_blank" rel="noopener">Visit channel</a></div></div>
    </div>
    <h2 class="sect-title">About Next Study <span class="line"></span></h2>
    <div class="desc"><p>Next Study brings batch lectures, class notes / DPPs and practice quizzes together in one place. Lectures stream in HLS/DASH (or YouTube where the teacher posted there), notes open as PDFs right in the page, and DPP quizzes run here with a timer — in OMR mode the question-paper PDF is shown alongside the answer bubbles.</p></div>
  `);
}

function page404() {
  ++routeToken;
  shell(`<div class="empty"><div class="big">🧭</div><h2>Page not found</h2><p>That page doesn't exist here.</p><br/><a class="btn" data-link href="/">← Back home</a></div>`);
}

/* ============================================================
   ROUTER
   ============================================================ */
function cleanupPage() {
  clearInterval(carouselTimer);
  if (playerCleanup) { try { playerCleanup(); } catch {} playerCleanup = null; }
  routeToken++;
}

function route() {
  cleanupPage();
  const path = location.pathname.replace(/\/+$/, "") || "/";
  const params = new URLSearchParams(location.search);
  const seg = path.split("/").filter(Boolean).map(decodeURIComponent);
  document.title = "Next Study — Batches, Lectures & Notes";

  if (path === "/" || path === "/study/batches" || (seg[0] === "study" && seg[1] === "batches" && seg.length === 2)) {
    return pageHome();
  }
  if (seg[0] === "study" && seg[1] === "batches" && seg.length === 3) {
    return pageBatch(seg[2]);
  }
  if (seg[0] === "study" && seg[1] === "batches" && seg[2] && seg[3] === "subjects" && seg[4] && seg.length === 5) {
    return pageSubject(seg[2], seg[4], params);
  }
  if (seg[0] === "study" && seg[1] === "batches" && seg[2] && seg[3] === "subjects" && seg[4] && seg[5] === "subject-topics" && seg[6] && seg.length === 7) {
    return pageChapter(seg[2], seg[4], seg[6], params);
  }
  if (path === "/watch") return pageWatch(params);
  if (path === "/notes") return pageNotes(params);
  if (path === "/quiz") return pageQuiz(params);
  if (path === "/mybatches") return pageMyBatches();
  if (path === "/contact") return pageContact();
  page404();
}

route();
