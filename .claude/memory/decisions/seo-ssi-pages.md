---
name: seo-ssi-pages
description: SEO for the SPA = nginx SSI fills index.html head + parcel summary from the Bun server; only saved parcels are indexed; sitemap from ParcelReport; /api disallowed.
keywords: [seo, ssi, nginx, sitemap, robots, canonical, noindex, google search console, title, og, 404]
source: user decision 2026-11-30 (chose server injection over full SSR)
updated: 2026-11-30
---

### Rule / Fact
- `apps/web/index.html` has two SSI includes: `/_seo/head$request_uri` (stub = default title/description block) and `/_seo/body$request_uri` inside `#root`. nginx (`location = /index.html`, `ssi on`) fetches them from the server's `/_seo/*` (internal location). Built by `apps/server/src/services/seo-page.ts`.
- Titles/descriptions of static pages and the parcel title live in `packages/shared/src/seo.ts` (`STATIC_PAGES`, `parcelPageTitle`); the web app sets the same `document.title` (`useDocumentTitle`), so Google's rendered title matches the HTML.
- Parcel with a saved `ParcelReport` → title, description, canonical `https://reginfo.lt/parcel/<encoded>`, plain summary in `#root` (React replaces it). Parcel without one → `noindex` (no report build for crawlers).
- `/sitemap.xml` (server) = indexable static pages + all saved parcels with lastmod. `robots.txt` disallows `/api/` only; `/rpc` must stay open (Google renders parcel pages through it).
- nginx lists the SPA routes explicitly; any other path → index.html with status 404 + `noindex`. New route = add it to `App.tsx`, `STATIC_PAGES` and the nginx regex.

### Why
Google crawled `/api/infostatyba/url` (found via the wait page's fetch), each crawl triggering a slow Infostatyba scrape; parcel pages were empty HTML with one shared title. SSI keeps HTML and asset hashes owned by the nginx image (no copy of index.html in the server) and degrades to the old SPA when the server is down. Rejected: full React SSR (big refactor: Leaflet, streaming report, localStorage); meta tags only (content still behind slow /rpc).

### How to apply
- SSI escapes `$request_uri` again: the server decodes the page path up to 3 times (`decodePagePath`).
- `rewrite … last` to /index.html changes `$uri`, so SSI must use `$request_uri`, never `$uri`.
- Verify with Docker: nginx-unprivileged + `--add-host server:host-gateway` + local Bun server.

Related: [[dokploy-deployment]], [[infostatyba-project-links]]
