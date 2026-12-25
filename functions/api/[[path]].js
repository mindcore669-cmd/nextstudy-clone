/**
 * Next Study clone — API proxy layer (Cloudflare Pages Function)
 *
 * Everything under /api/* is forwarded to the upstream catalogue API with:
 *  - retry + backoff for the intermittent "relay rate-limited" JSON responses
 *  - short edge caching for catalogue endpoints (Cache API)
 *  - streaming passthrough for HLS/DASH manifests & video segments
 *  - /api/pdf — streams study-note PDFs with a correct application/pdf type
 *  - wide-open CORS so the app (and any iframe host) can call it
 */

const UPSTREAM = "https://pw.nextstudys.com";

/** Endpoints whose JSON payload should be retried when the relay is rate-limited */
const RELAY_JSON = new Set([
  "TopicInfo",
  "BatchInfo",
  "GetPdf",
  "QuizInfo",
  "SubjectInfo",
  "AllBatches",
  "searchBatch",
  "deepSearchBatch",
  "todays-schedule",
  "AboutMe",
  "og-stream",
]);

/** Endpoints that stream binary/media — never buffer, never retry-parse */
const STREAMING = new Set(["m", "segment-proxy", "get-otp"]);

/** Catalogue responses worth caching at the edge for a short while */
const CACHEABLE = {
  AllBatches: 120,
  searchBatch: 60,
  deepSearchBatch: 60,
  SubjectInfo: 300,
  BatchInfo: 300,
  TopicInfo: 90,
  QuizInfo: 60,
};

const ALLOWED_PDF_HOSTS = new Set([
  "static.pw.live",
  "d2bps9p1kiy4ka.cloudfront.net",
  "d1d34p8vz63oiq.cloudfront.net",
  "pw.nextstudys.com",
]);

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function corsHeaders() {
  return {
    "access-control-allow-origin": "*",
    "access-control-allow-methods": "GET, HEAD, POST, OPTIONS",
    "access-control-allow-headers": "*",
  };
}

function json(data, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      "content-type": "application/json; charset=utf-8",
      "cache-control": "no-store",
      ...corsHeaders(),
    },
  });
}

/* ------------------------------------------------------------------ */
/* PDF proxy: /api/pdf?u=<encoded direct url>                          */
/* ------------------------------------------------------------------ */
async function handlePdf(url) {
  const u = url.searchParams.get("u") || url.searchParams.get("url");
  if (!u) return json({ success: false, error: "missing url" }, 400);

  let parsed;
  try {
    parsed = new URL(u);
  } catch {
    return json({ success: false, error: "invalid url" }, 400);
  }
  if (parsed.protocol !== "https:" || !ALLOWED_PDF_HOSTS.has(parsed.hostname)) {
    return json({ success: false, error: "host not allowed" }, 403);
  }

  try {
    const res = await fetch(parsed.toString(), {
      headers: { referer: `${UPSTREAM}/` },
      cf: { cacheTtl: 3600 },
    });
    if (!res.ok) {
      return json({ success: false, error: `upstream returned ${res.status}` }, 502);
    }
    const name = decodeURIComponent(
      (parsed.pathname.split("/").pop() || "notes.pdf").replace(/[^\w.\- ]+/g, "_")
    );
    const headers = new Headers(corsHeaders());
    headers.set("content-type", "application/pdf");
    headers.set("content-disposition", `inline; filename="${name}"`);
    headers.set("cache-control", "public, max-age=3600");
    headers.set("x-content-type-options", "nosniff");
    return new Response(res.body, { status: 200, headers });
  } catch (err) {
    return json({ success: false, error: String(err && err.message || err) }, 502);
  }
}

/* ------------------------------------------------------------------ */
/* Upstream forwarding with retry / cache / streaming                  */
/* ------------------------------------------------------------------ */
function buildUpstreamHeaders(request) {
  const h = new Headers();
  const accept = request.headers.get("accept");
  h.set("accept", accept || "application/json, text/plain, */*");
  h.set("accept-language", request.headers.get("accept-language") || "en-US,en;q=0.9");
  const range = request.headers.get("range");
  if (range) h.set("range", range);
  const contentType = request.headers.get("content-type");
  if (contentType) h.set("content-type", contentType);
  // Identify as the web client upstream expects
  h.set("client-type", "WEB");
  h.set("client-id", "5eb393ee95fab7468a79d189");
  h.set("client-version", "201");
  h.set("origin", UPSTREAM);
  h.set("referer", `${UPSTREAM}/`);
  return h;
}

/**
 * Transient upstream failures worth retrying:
 *  - explicit relay rate-limit flag
 *  - "currently unavailable" / rate-limited style messages
 *  - og-stream provider diagnostics stuck in cooldown/timeout
 *    (e.g. { streamNext: "not-found", official: "cooldown", ... } with
 *    HTTP 404) — these free up as upstream indexes/frees streams.
 */
function isTransient(body) {
  if (!body || typeof body !== "object") return false;
  if (body.relayRateLimited) return true;
  if (
    body.success === false &&
    /rate-limited|temporarily busy|currently unavailable|cooldown/i.test(body.message || "")
  ) {
    return true;
  }
  const dg = body.diagnostics;
  if (dg && typeof dg === "object") {
    return Object.values(dg).some((v) => /cooldown|timeout/i.test(String(v)));
  }
  return false;
}

async function forward(context, sub, url) {
  const { request } = context;
  const target = `${UPSTREAM}/api/${sub}${url.search}`;
  const isStream = STREAMING.has(sub);
  const isPost = request.method === "POST";
  // og-stream upstream calls can themselves take 10-20s; cap its attempts
  // so a genuinely-unavailable stream fails gracefully instead of hanging.
  const maxTry = isStream ? 1 : sub === "og-stream" ? 3 : RELAY_JSON.has(sub) ? 4 : 2;
  // Buffer POST bodies so retries can resend them (e.g. todays-schedule)
  let postBody = null;
  if (isPost) {
    try {
      postBody = await request.clone().text();
    } catch {
      postBody = null;
    }
  }

  let res = null;
  let lastErr = null;
  const BACKOFF = [0, 2000, 5000, 9000, 12000];

  for (let attempt = 0; attempt < maxTry; attempt++) {
    if (attempt > 0) await sleep((BACKOFF[attempt] || 8000) + Math.random() * 500);
    try {
      res = await fetch(target, {
        method: isPost ? "POST" : request.method === "HEAD" ? "HEAD" : "GET",
        headers: buildUpstreamHeaders(request),
        body: isPost && postBody ? postBody : undefined,
        redirect: "manual",
      });
    } catch (err) {
      lastErr = err;
      res = null;
      continue;
    }

    // Peek at JSON relay responses (including error statuses like the
    // og-stream HTTP 404 "cooldown" payloads) to detect transient failures.
    if (!isStream && RELAY_JSON.has(sub) && (res.headers.get("content-type") || "").includes("json")) {
      const clone = res.clone();
      try {
        const body = await clone.json();
        if (attempt < maxTry - 1 && isTransient(body)) continue; // retry with backoff
      } catch {
        /* not JSON after all — pass through */
      }
    }
    break;
  }

  if (!res) {
    return json(
      { success: false, error: `upstream unreachable${lastErr ? ": " + (lastErr.message || lastErr) : ""}` },
      502
    );
  }

  const headers = new Headers(res.headers);
  // Strip any framing / CSP headers from upstream so our own policy wins
  headers.delete("content-security-policy");
  headers.delete("content-security-policy-report-only");
  headers.delete("x-frame-options");
  for (const [k, v] of Object.entries(corsHeaders())) headers.set(k, v);

  const ttl = CACHEABLE[sub];
  if (ttl && res.ok) {
    headers.set("cache-control", `public, max-age=${ttl}`);
    // Best-effort edge cache for repeat visitors
    try {
      const cache = caches.default;
      const key = new Request(target, { method: "GET" });
      const hit = await cache.match(key);
      if (!hit) context.waitUntil(cache.put(key, res.clone()));
    } catch {
      /* cache API unavailable in some runtimes */
    }
  } else if (isStream) {
    headers.set("cache-control", "no-store");
  }

  return new Response(res.body, { status: res.status, headers });
}

/* ------------------------------------------------------------------ */
/* Router                                                              */
/* ------------------------------------------------------------------ */
export async function onRequest(context) {
  const { request, params } = context;
  const url = new URL(request.url);

  if (request.method === "OPTIONS") {
    return new Response(null, { status: 204, headers: corsHeaders() });
  }

  const sub = (params.path || []).map(encodeURIComponent).join("/");

  if (!sub) return json({ success: false, error: "unknown endpoint" }, 404);
  if (sub === "pdf") return handlePdf(url);

  // Basic allow-list: only forward plausible API endpoint names
  if (!/^[A-Za-z0-9_\-/]+$/.test(sub)) {
    return json({ success: false, error: "bad endpoint" }, 400);
  }

  return forward(context, sub, url);
}
