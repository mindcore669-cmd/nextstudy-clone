/**
 * SPA shell handler (Cloudflare Pages Function).
 *
 * Serves index.html for every non-API, non-asset path so client-side
 * routes (/study/..., /watch, /notes, /quiz, ...) work as deep links
 * without Pages' pretty-URL redirect canonicalising them to "/".
 * Static assets and /api/* are passed through untouched.
 */
export async function onRequest(context) {
  const url = new URL(context.request.url);
  const path = url.pathname;

  if (path.startsWith("/api/")) {
    return context.next();
  }

  // Anything that looks like a file (app.js, styles.css, img/*, vendor/*, …)
  if (/\.[a-zA-Z0-9]{1,10}$/.test(path)) {
    return context.next();
  }

  // SPA route: serve the shell at the requested URL (no redirect).
  // NOTE: fetch "/" (not "/index.html") from ASSETS — Pages canonicalises
  // /index.html → / with a 308 pretty-URL redirect, which would lose the route.
  const indexUrl = new URL("/", url);
  const res = await context.env.ASSETS.fetch(new Request(indexUrl.toString(), context.request));
  if (res.status >= 300 && res.status < 400) {
    // Defensive: follow a canonicalisation redirect manually and serve 200.
    const loc = res.headers.get("location");
    if (loc) return context.env.ASSETS.fetch(new Request(new URL(loc, url).toString(), context.request));
  }
  return res;
}
