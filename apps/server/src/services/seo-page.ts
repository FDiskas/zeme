import {
  NOT_FOUND_PAGE,
  PARCEL_PATH_PREFIX,
  SITE_DESCRIPTION,
  SITE_NAME,
  SITE_URL,
  STATIC_PAGES,
  hasStreetAddress,
  normalizePagePath,
  parcelPageTitle,
  parcelPath,
  parcelPlace,
  parcelReportSchema,
  staticPageMeta,
  type PageMeta,
  type ParcelReport,
} from "@zeme/shared";
import { prisma } from "../db";
import { escapeHtml, formatValue, getReportMetrics, renderParcelSummaryTable } from "./report-summary";

// What nginx writes into apps/web/index.html for each page through SSI: the
// head (title, description, canonical address, share preview) and, for a
// parcel whose report is saved, a plain summary inside #root that search
// engines read before the app replaces it. A parcel without a saved report is
// not indexed: building one takes some twenty registry queries.

interface SeoPage extends PageMeta {
  canonicalPath?: string;
  body: string;
}

const SHARE_IMAGE_URL = `${SITE_URL}/screens/hero-ortho.jpg`;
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
    metaTag("property", "og:image", SHARE_IMAGE_URL),
    metaTag("name", "twitter:card", "summary_large_image"),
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
function decodePagePath(rawPath: string): string {
  let path = rawPath || "/";
  for (let round = 0; round < 3 && path.includes("%"); round++) {
    try {
      path = decodeURIComponent(path);
    } catch {
      break;
    }
  }
  return path;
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

async function parcelPage(cadastralRegNo: string): Promise<SeoPage> {
  if (!cadastralRegNo || cadastralRegNo.length > MAX_CADASTRAL_LENGTH) return { ...NOT_FOUND_PAGE, body: "" };

  const report = await savedReport(cadastralRegNo);
  if (!report) {
    return { title: parcelPageTitle({ cadastralRegNo }), description: SITE_DESCRIPTION, indexable: false, body: "" };
  }
  return {
    title: parcelPageTitle(report),
    description: parcelDescription(report),
    indexable: true,
    canonicalPath: parcelPath(report.cadastralRegNo),
    body: renderParcelSummary(report),
  };
}

async function savedReport(cadastralRegNo: string): Promise<ParcelReport | undefined> {
  const row = await prisma.parcelReport.findUnique({
    where: { cadastralRegNo },
    select: { reportData: true },
  });
  if (!row) return undefined;
  try {
    const parsed = parcelReportSchema.safeParse(JSON.parse(row.reportData));
    return parsed.success ? parsed.data : undefined;
  } catch {
    return undefined;
  }
}

// "Žemės sklypas Tilto g. 2A, Vilniaus m. (kad. Nr. 0101/0041:0102): plotas
// 0,18 ha, paskirtis – Kita, pastatų: 1. Ribos, …"
function parcelDescription(report: ParcelReport): string {
  const metrics = getReportMetrics(report);
  const place = parcelPlace(report);
  const subject = place
    ? `Žemės sklypas ${place} (kad. Nr. ${report.cadastralRegNo})`
    : `Žemės sklypas, kad. Nr. ${report.cadastralRegNo}`;
  const facts = [
    typeof metrics.areaHa === "number" ? `plotas ${formatValue(metrics.areaHa)} ha` : "",
    typeof metrics.landUse === "string" && metrics.landUse ? `paskirtis – ${metrics.landUse}` : "",
    typeof metrics.buildingsCount === "number" ? `pastatų: ${metrics.buildingsCount}` : "",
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
