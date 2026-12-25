# Next Study — Batches, Lectures, Notes & Quizzes

A full-featured clone of the Next Study learning platform, deployed on
**Cloudflare Pages**. Everything is real, live data:

- **Batches** — browse/search the live catalogue (AllBatches / searchBatch), open any batch to see its subjects and teachers.
- **Lectures that play** — chapter lectures stream via the upstream
  `og-stream` resolver through a same-origin HLS/DASH relay
  (`/api/m`), with hls.js / dash.js playback, quality & speed controls,
  fullscreen, resume-position and an "Up next" playlist. YouTube
  lectures embed via the YouTube player.
- **Notes that open** — class notes & DPP PDFs are served through an
  `/api/pdf` relay (correct `application/pdf`, inline viewing +
  download) and render in the in-page PDF viewer.
- **Exercises / quizzes** — DPP quizzes run in-page with a timer;
  OMR-mode quizzes show the question-paper PDF next to answer bubbles.

## Iframe-friendly ("de-branded")
The site is built to be embedded in iframes anywhere:

- No `X-Frame-Options` header is sent.
- CSP is `frame-ancestors *` (any ancestor allowed) — see `public/_headers`.
- No frame-busting scripts; the player, PDF viewer and YouTube embeds
  are all designed to work inside an iframe.

## Architecture
- `public/` — SPA (vanilla JS router): home, batch, subject, chapter
  (lectures/notes/exercises tabs), `/watch` player, `/notes` PDF viewer,
  `/quiz`.
- `functions/api/[[path]].js` — Pages Function proxying `/api/*` to the
  upstream catalogue with retry/backoff for relay rate-limiting, edge
  caching for catalogue responses, streaming passthrough for
  HLS/DASH segments, POST forwarding, and the `/api/pdf` file relay.
- `functions/[[catchall]].js` — serves the SPA shell at the requested
  URL for deep links (no pretty-URL redirect to `/`).

## Run locally
```bash
npm install
npm run dev        # wrangler pages dev public --port 8788
```

## Deploy (Cloudflare Pages)
```bash
npm run deploy     # wrangler pages deploy public
```
Or connect this repo in the Cloudflare Pages dashboard
(build output directory: `public`, production branch: `main`).
