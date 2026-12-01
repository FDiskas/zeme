import {
  NOT_FOUND_PAGE,
  PARCEL_PATH_PREFIX,
  SITE_DESCRIPTION,
  SITE_NAME,
  SITE_URL,
  STATIC_PAGES,
  hasStreetAddress,
  normalizeCadastralRegNo,
  normalizePagePath,
  parcelPageTitle,
  parcelPath,
  parcelPlace,
  staticPageMeta,
  type PageMeta,
  type ParcelReport,
} from "@zeme/shared";
import { prisma } from "../db";
import { loadParcelPreview, type ParcelPreview } from "./parcel-preview";
import { escapeHtml, formatValue, renderParcelSummaryTable } from "./report-summary";
import { parcelShareImage } from "./share-image";

// What nginx writes into apps/web/index.html for each page through SSI: the
// head (title, description, canonical address, share preview) and, for a
// parcel whose report is saved, a plain summary inside #root that search
// engines read before the app replaces it. A parcel without a saved report is
// not indexed: building one takes some twenty registry queries. It still gets
// its own title, description and share picture from what is known of it.

interface SeoPage extends PageMeta {
  canonicalPath?: string;
  // The picture a shared link shows; the site's own when the page has none.
  imagePath?: string;
  body: string;
}

const SHARE_IMAGE_URL = `${SITE_URL}/screens/hero-ortho.jpg`;
const SHARE_IMAGE_WIDTH = 1200;
const SHARE_IMAGE_HEIGHT = 630;
export const PARCEL_IMAGE_PREFIX = "/og/parcel/";
const MAX_CADASTRAL_LENGTH = 64;
// Head and body come as two requests per page view; both read one entry.
const PAGE_CACHE_TTL_MS = 60_000;
const PAGE_CACHE_LIMIT = 500;
// The most addresses one sitemap file may list (sitemaps.org).
const SITEMAP_URL_LIMIT = 50_000;

const pageCache = new Map<string, { expiresAt: number; page: Promise<SeoPage> }>();

export async function renderSeoHead(rawPath: string): Promise<string> {
  const page = await seoPage(decodePagePath(rawPath));
  const canonicalUrl = page.canonicalPath ? `${SITE_URL}${page.canonicalPath}` : undefined;
  const imageUrl = page.imagePath ? `${SITE_URL}${page.imagePath}` : SHARE_IMAGE_URL;
  const tags = [
    `<title>${escapeHtml(page.title)}</title>`,
    metaTag("name", "description", page.description),
    page.indexable && canonicalUrl
      ? `<link rel="canonical" href="${escapeHtml(canonicalUrl)}" />`
      : metaTag("name", "robots", "noindex"),
    metaTag("property", "og:type", "website"),
    metaTag("property", "og:site_name", SITE_NAME),
    metaTag("property", "og:locale", "lt_LT"),
    metaTag("property", "og:title", page.title),
    metaTag("property", "og:description", page.description),
    canonicalUrl ? metaTag("property", "og:url", canonicalUrl) : "",
    metaTag("property", "og:image", imageUrl),
    page.imagePath ? metaTag("property", "og:image:type", "image/jpeg") : "",
    page.imagePath ? metaTag("property", "og:image:width", String(SHARE_IMAGE_WIDTH)) : "",
    page.imagePath ? metaTag("property", "og:image:height", String(SHARE_IMAGE_HEIGHT)) : "",
    metaTag("property", "og:image:alt", page.title),
    metaTag("name", "twitter:card", "summary_large_image"),
    metaTag("name", "twitter:title", page.title),
    metaTag("name", "twitter:description", page.description),
    metaTag("name", "twitter:image", imageUrl),
  ];
  return tags.filter(Boolean).join("\n    ");
}

export async function renderSeoBody(rawPath: string): Promise<string> {
  return (await seoPage(decodePagePath(rawPath))).body;
}

export async function renderSitemap(): Promise<string> {
  const staticPaths = Object.entries(STATIC_PAGES)
    .filter(([, meta]) => meta.indexable)
    .map(([path]) => path);
  const parcels = await prisma.parcelReport.findMany({
    where: { reportData: { not: "{}" } },
    select: { cadastralRegNo: true, updatedAt: true },
    orderBy: { updatedAt: "desc" },
    take: SITEMAP_URL_LIMIT - staticPaths.length,
  });
  const urls = [
    ...staticPaths.map((path) => sitemapUrl(path)),
    ...parcels.map((parcel) => sitemapUrl(parcelPath(parcel.cadastralRegNo), parcel.updatedAt)),
  ];
  return `<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
${urls.join("\n")}
</urlset>
`;
}

function sitemapUrl(path: string, lastModified?: Date): string {
  const lastmod = lastModified ? `<lastmod>${lastModified.toISOString()}</lastmod>` : "";
  return `  <url><loc>${escapeHtml(`${SITE_URL}${path}`)}</loc>${lastmod}</url>`;
}

function metaTag(attribute: "name" | "property", key: string, content: string): string {
  return `<meta ${attribute}="${key}" content="${escapeHtml(content)}" />`;
}

// nginx hands the page address over escaped once or twice (the SSI include
// escapes $request_uri again); page paths and cadastral numbers hold no "%".
// A shared link often carries a query (?fbclid=…), which is no part of the page.
function decodePagePath(rawPath: string): string {
  let path = rawPath || "/";
  for (let round = 0; round < 3 && path.includes("%"); round++) {
    try {
      path = decodeURIComponent(path);
    } catch {
      break;
    }
  }
  return path.split(/[?#]/, 1)[0] || "/";
}

function seoPage(path: string): Promise<SeoPage> {
  const now = Date.now();
  const cached = pageCache.get(path);
  if (cached && cached.expiresAt > now) return cached.page;

  const page = resolvePage(path);
  page.catch(() => pageCache.delete(path));
  pageCache.delete(path);
  pageCache.set(path, { expiresAt: now + PAGE_CACHE_TTL_MS, page });
  if (pageCache.size > PAGE_CACHE_LIMIT) pageCache.delete(pageCache.keys().next().value!);
  return page;
}

async function resolvePage(path: string): Promise<SeoPage> {
  if (path.startsWith(PARCEL_PATH_PREFIX)) return parcelPage(path.slice(PARCEL_PATH_PREFIX.length));

  const meta = staticPageMeta(path);
  if (!meta) return { ...NOT_FOUND_PAGE, body: "" };
  return { ...meta, canonicalPath: normalizePagePath(path), body: "" };
}

async function parcelPage(rawCadastralRegNo: string): Promise<SeoPage> {
  if (!rawCadastralRegNo || rawCadastralRegNo.length > MAX_CADASTRAL_LENGTH) return { ...NOT_FOUND_PAGE, body: "" };
  // "0101/41:102" is the parcel "0101/0041:0102": one page, one picture.
  const cadastralRegNo = normalizeCadastralRegNo(rawCadastralRegNo) ?? rawCadastralRegNo;

  const preview = await loadParcelPreview(cadastralRegNo).catch(() => undefined);
  if (!preview) {
    return { title: parcelPageTitle({ cadastralRegNo }), description: SITE_DESCRIPTION, indexable: false, body: "" };
  }

  // Draw the picture now: the crawler asks for it right after the page.
  void parcelShareImage(preview);
  const page = {
    title: parcelPageTitle(preview),
    description: parcelDescription(preview),
    imagePath: parcelImagePath(preview.cadastralRegNo),
  };
  if (!preview.report) return { ...page, indexable: false, body: "" };
  return {
    ...page,
    indexable: true,
    canonicalPath: parcelPath(preview.report.cadastralRegNo),
    body: renderParcelSummary(preview.report),
  };
}

export function parcelImagePath(cadastralRegNo: string): string {
  return `${PARCEL_IMAGE_PREFIX}${encodeURIComponent(cadastralRegNo)}.jpg`;
}

// The parcel's picture for /og/parcel/<number>.jpg, or undefined when the
// parcel is unknown (or its picture cannot be drawn).
export async function renderParcelShareImage(rawPath: string): Promise<Buffer | undefined> {
  const name = decodePagePath(rawPath).replace(/^\//, "");
  if (!name.endsWith(".jpg")) return undefined;
  const cadastralRegNo = normalizeCadastralRegNo(name.slice(0, -".jpg".length));
  if (!cadastralRegNo) return undefined;
  const preview = await loadParcelPreview(cadastralRegNo);
  return preview ? parcelShareImage(preview) : undefined;
}

// "Žemės sklypas Tilto g. 2A, Vilniaus m. (kad. Nr. 0101/0041:0102): plotas
// 0,18 ha, paskirtis – Kita, pastatų: 1. Ribos, …"
function parcelDescription(preview: ParcelPreview): string {
  const place = parcelPlace(preview);
  const subject = place
    ? `Žemės sklypas ${place} (kad. Nr. ${preview.cadastralRegNo})`
    : `Žemės sklypas, kad. Nr. ${preview.cadastralRegNo}`;
  const facts = [
    typeof preview.areaHa === "number" ? `plotas ${formatValue(preview.areaHa)} ha` : "",
    preview.landUse ? `paskirtis – ${preview.landUse}` : "",
    typeof preview.buildingsCount === "number" ? `pastatų: ${preview.buildingsCount}` : "",
  ].filter(Boolean);
  const factList = facts.length > 0 ? `: ${facts.join(", ")}` : "";
  return `${subject}${factList}. Ribos, pastatai, apribojimai ir vertė iš viešų registrų.`;
}

function renderParcelSummary(report: ParcelReport): string {
  const heading = hasStreetAddress(report) ? report.address : "Žemės sklypas be priskirto adreso";
  const locality = !hasStreetAddress(report) && report.locality ? `, ${report.locality}` : "";
  const sections = report.reportPanels
    .filter((panel) => panel.status !== "error" && panel.items.length > 0)
    .map((panel) => `<li>${escapeHtml(panel.title)}</li>`)
    .join("");
  return `<main id="main" class="container pt-4 pb-24">
  <h1>${escapeHtml(heading)}</h1>
  <p>Kadastro Nr. ${escapeHtml(report.cadastralRegNo)}${escapeHtml(locality)}</p>
  ${renderParcelSummaryTable(report)}
  ${sections ? `<h2>Ataskaitoje</h2><ul>${sections}</ul>` : ""}
  <p><a href="/">Ieškoti kito sklypo</a></p>
</main>`;
}
