import { RPCHandler } from "@orpc/server/fetch";
import { appRouter } from "./router";
import { env } from "./env";
import { prisma } from "./db";
import { join } from "node:path";
import { SITE_URL } from "@zeme/shared";
import { cachedInfostatybaProjectUrl, infostatybaProjectUrl } from "./services/infostatyba-link";
import { infostatybaWaitPage } from "./services/infostatyba-wait-page";
import { PARCEL_IMAGE_PREFIX, renderParcelShareImage, renderSeoBody, renderSeoHead, renderSitemap } from "./services/seo-page";

const SEO_HEAD_PREFIX = "/_seo/head";
const SEO_BODY_PREFIX = "/_seo/body";
const HTML_HEADERS = { "Content-Type": "text/html; charset=utf-8" };

// Ensure DB schema exists without relying on prisma CLI at runtime.
// Idempotent — safe to run on every startup.
await prisma.$executeRawUnsafe(`
  CREATE TABLE IF NOT EXISTS "ParcelReport" (
    "id"             TEXT NOT NULL PRIMARY KEY,
    "address"        TEXT NOT NULL,
    "cadastralRegNo" TEXT NOT NULL,
    "coordinates"    TEXT NOT NULL,
    "reportData"     TEXT NOT NULL,
    "pdfCachedPath" TEXT,
    "createdAt"      DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt"      DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
  )
`);
await prisma.$executeRawUnsafe(
  `CREATE UNIQUE INDEX IF NOT EXISTS "ParcelReport_cadastralRegNo_key" ON "ParcelReport"("cadastralRegNo")`
);
await prisma.$executeRawUnsafe(
  `CREATE INDEX IF NOT EXISTS "ParcelReport_cadastralRegNo_idx" ON "ParcelReport"("cadastralRegNo")`
);
await prisma.$executeRawUnsafe(
  `CREATE INDEX IF NOT EXISTS "ParcelReport_address_idx" ON "ParcelReport"("address")`
);
await prisma.$executeRawUnsafe(`
  CREATE TABLE IF NOT EXISTS "ForestCuttingPermit" (
    "id"                 TEXT NOT NULL PRIMARY KEY,
    "tipas"              TEXT NOT NULL,
    "galiojaNuo"         TEXT,
    "galiojaIki"         TEXT,
    "kadastrinisNr"      TEXT,
    "padalinys"          TEXT,
    "girininkija"        TEXT,
    "kvartalas"          TEXT,
    "sklypas"            TEXT,
    "kertamasPlotas"     REAL,
    "vyraujantysMedziai" TEXT,
    "kirtimoRusis"       TEXT,
    "atkurimoBudas"      TEXT,
    "nuosavybesForma"    TEXT,
    "leidBusena"         TEXT,
    "turis"              REAL,
    "savivaldybe"        TEXT,
    "minLng"             REAL NOT NULL,
    "minLat"             REAL NOT NULL,
    "maxLng"             REAL NOT NULL,
    "maxLat"             REAL NOT NULL,
    "geometry"           TEXT NOT NULL
  )
`);
await prisma.$executeRawUnsafe(
  `CREATE INDEX IF NOT EXISTS "ForestCuttingPermit_kadastrinisNr_idx" ON "ForestCuttingPermit"("kadastrinisNr")`
);
await prisma.$executeRawUnsafe(
  `CREATE INDEX IF NOT EXISTS "ForestCuttingPermit_minLng_maxLng_idx" ON "ForestCuttingPermit"("minLng", "maxLng")`
);
await prisma.$executeRawUnsafe(
  `CREATE INDEX IF NOT EXISTS "ForestCuttingPermit_minLat_maxLat_idx" ON "ForestCuttingPermit"("minLat", "maxLat")`
);
await prisma.$executeRawUnsafe(`
  CREATE TABLE IF NOT EXISTS "ForestCuttingDatasetMeta" (
    "id"        INTEGER NOT NULL PRIMARY KEY,
    "fetchedAt" DATETIME NOT NULL
  )
`);
console.log("[DB] Schema ready.");

const rpcHandler = new RPCHandler(appRouter);
const port = env.PORT;

const server = Bun.serve({
  port,
  // Bun closes a connection idle for 10 s by default, which cut off report
  // builds and PDF renders. Streamed reports send a keep-alive every 5 s.
  idleTimeout: 120,
  fetch: async (request) => {
    const { pathname } = new URL(request.url);

    if (pathname.startsWith("/rpc")) {
      const result = await rpcHandler.handle(request, { prefix: "/rpc" });

      if (result.matched) {
        return result.response;
      }
    }

    if (pathname.startsWith("/api/pdf/")) {
      const filename = pathname.slice("/api/pdf/".length);
      if (filename.includes("..") || filename.includes("/")) {
        return new Response("Invalid filename", { status: 400 });
      }
      const filePath = join(process.cwd(), "generated", "pdf", filename);
      const file = Bun.file(filePath);
      if (await file.exists()) {
        return new Response(file, {
          headers: {
            "Content-Type": "application/pdf",
            "Content-Disposition": `inline; filename="${filename}"`,
          },
        });
      } else {
        return new Response("File not found", { status: 404 });
      }
    }

    // A building document's Infostatyba project page. Finding it takes the
    // site's search (seconds), so a reader first gets a page that says so and
    // asks /url; a known answer redirects at once.
    if (pathname === "/api/infostatyba" || pathname === "/api/infostatyba/url") {
      const params = new URL(request.url).searchParams;
      const address = (params.get("adresas") ?? "").slice(0, 300);
      const projectName = (params.get("pavadinimas") ?? "").slice(0, 600);
      if (!address) return new Response("Missing adresas", { status: 400 });
      if (pathname.endsWith("/url")) {
        return Response.json({ url: await infostatybaProjectUrl(address, projectName) });
      }
      const known = cachedInfostatybaProjectUrl(address, projectName);
      if (known) return Response.redirect(known, 302);
      const lookup = `/api/infostatyba/url?${new URLSearchParams({ adresas: address, pavadinimas: projectName })}`;
      return new Response(infostatybaWaitPage(lookup), { headers: HTML_HEADERS });
    }

    // Parts of index.html that nginx fills in per page (SSI); only nginx's own
    // subrequests reach them. The rest of the path is the page's address.
    if (pathname.startsWith(SEO_HEAD_PREFIX)) {
      return new Response(await renderSeoHead(pathname.slice(SEO_HEAD_PREFIX.length)), { headers: HTML_HEADERS });
    }
    if (pathname.startsWith(SEO_BODY_PREFIX)) {
      return new Response(await renderSeoBody(pathname.slice(SEO_BODY_PREFIX.length)), { headers: HTML_HEADERS });
    }
    // The picture a shared link to a parcel shows. Without one (the parcel is
    // unknown, or Chromium is not there to draw it) the site's own picture.
    if (pathname.startsWith(PARCEL_IMAGE_PREFIX)) {
      const image = await renderParcelShareImage(pathname.slice(PARCEL_IMAGE_PREFIX.length - 1));
      if (!image) return Response.redirect(`${SITE_URL}/screens/hero-ortho.jpg`, 302);
      return new Response(new Uint8Array(image), {
        headers: { "Content-Type": "image/jpeg", "Cache-Control": "public, max-age=3600" },
      });
    }
    if (pathname === "/sitemap.xml") {
      return new Response(await renderSitemap(), { headers: { "Content-Type": "application/xml; charset=utf-8" } });
    }

    if (pathname === "/api/health") {
      return Response.json({ ok: true, service: "zeme-server" });
    }

    return new Response("Not found", { status: 404 });
  },
});

console.log(`zeme server listening on http://localhost:${server.port}`);
