import puppeteer from "puppeteer";
import { createHash } from "node:crypto";
import { mkdir, readFile, readdir, rm, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { SITE_NAME, parcelPlace } from "@zeme/shared";
import { env } from "../env";
import { renderParcelMapHtml, type MapFrame, type MapPalette } from "./parcel-map-image";
import type { ParcelPreview } from "./parcel-preview";
import { escapeHtml, formatValue } from "./report-summary";

// The picture a shared link to a parcel shows (og:image): the parcel on the
// map, named in a label. 1200 × 630 (1.91:1) is what Facebook, LinkedIn, Slack
// and WhatsApp show whole; X crops it to 2:1 (15 px off the top and bottom) and
// small cards (chat apps, Mastodon in a narrow column) cut it to a square from
// the middle. So everything that matters, the parcel and its label, sits in
// the middle 630 px, 48 px clear of the bottom edge; the sides are only map.
// A JPEG, as WhatsApp drops pictures over ~300 KB. Drawn by the same code as
// the PDF's map, in the site's colours (apps/web/src/tokens.css), kept on disk.

// Bump whenever the layout changes so pictures already made are drawn again.
const SHARE_IMAGE_VERSION = 2;
const IMAGE_WIDTH = 1200;
const IMAGE_HEIGHT = 630;
const SAFE_SIZE = 630;
const LABEL_BOTTOM = 48;
const LABEL_WIDTH = 560;
// The parcel stays in the middle square and above the label.
const MAP_FRAME: MapFrame = {
  width: IMAGE_WIDTH,
  height: IMAGE_HEIGHT,
  paddingX: (IMAGE_WIDTH - (SAFE_SIZE - 70)) / 2,
  paddingY: 190,
};
const JPEG_QUALITY = 82;
// Any parcel's picture can be asked for: the oldest ones go past this many.
const MAX_STORED_IMAGES = 2000;
const OUTPUT_DIR = () => join(process.cwd(), "generated", "og");
const FONTS_TIMEOUT_MS = 5000;

// tokens.css: accent, parcel, ink, ink-2, plate, rule.
const BRAND = {
  accent: "#ad5437",
  parcel: "#e16a3e",
  ink: "#231e1b",
  ink2: "#3c3733",
  muted: "#605954",
  plate: "#fffdfa",
  rule: "#dbd7ce",
};

// index.css: .map-parcel, .map-parcel-casing, .map-building, .map-neighbor.
const PALETTE: MapPalette = {
  parcelStroke: BRAND.parcel,
  parcelFill: BRAND.parcel,
  parcelFillOpacity: 0.2,
  parcelCasing: BRAND.ink,
  buildingStroke: BRAND.ink,
  buildingFill: BRAND.ink2,
  buildingFillOpacity: 0.3,
  neighborStroke: BRAND.ink2,
  neighborFill: BRAND.plate,
  neighborDash: "4 3",
};

const inFlight = new Map<string, Promise<Buffer | undefined>>();
// Chromium takes a few hundred MB: one picture at a time.
let queue: Promise<unknown> = Promise.resolve();

function safeFileId(cadastralRegNo: string): string {
  return cadastralRegNo.replace(/[^a-zA-Z0-9-_.]/g, "_");
}

function imageFileName(preview: ParcelPreview): string {
  const hash = createHash("sha256")
    .update(
      JSON.stringify([
        SHARE_IMAGE_VERSION,
        preview.cadastralRegNo,
        preview.address,
        preview.geometry,
        preview.areaHa,
        preview.landUse,
      ]),
    )
    .digest("hex")
    .slice(0, 12);
  return `${safeFileId(preview.cadastralRegNo)}-${hash}.jpg`;
}

// The JPEG, from disk or drawn now; undefined when Chromium is not there to
// draw it (the caller then falls back to the site's own picture).
export function parcelShareImage(preview: ParcelPreview): Promise<Buffer | undefined> {
  if (env.DISABLE_PDF) return Promise.resolve(undefined);
  const fileName = imageFileName(preview);
  const running = inFlight.get(fileName);
  if (running) return running;

  const job = queue.then(() => readOrRender(preview, fileName));
  queue = job.catch(() => undefined);
  inFlight.set(fileName, job);
  void job.finally(() => inFlight.delete(fileName));
  return job;
}

async function readOrRender(preview: ParcelPreview, fileName: string): Promise<Buffer | undefined> {
  const outDir = OUTPUT_DIR();
  const output = join(outDir, fileName);
  try {
    return await readFile(output);
  } catch {
    // Not drawn yet.
  }

  try {
    await mkdir(outDir, { recursive: true });
    const html = await buildHtml(preview);
    const browser = await puppeteer.launch({
      headless: true,
      executablePath: process.env.PUPPETEER_EXECUTABLE_PATH,
      args: ["--no-sandbox", "--disable-setuid-sandbox"],
    });
    try {
      const page = await browser.newPage();
      await page.setViewport({ width: IMAGE_WIDTH, height: IMAGE_HEIGHT });
      await page.setContent(html, { waitUntil: "load", timeout: FONTS_TIMEOUT_MS }).catch(() => undefined);
      // The site's fonts come from Google Fonts; without them a plain sans does.
      await Promise.race([
        page.evaluate(() => document.fonts.ready),
        new Promise((resolve) => setTimeout(resolve, FONTS_TIMEOUT_MS)),
      ]).catch(() => undefined);
      const bytes = Buffer.from(await page.screenshot({ type: "jpeg", quality: JPEG_QUALITY }));
      await writeFile(output, bytes);
      await removeOutdatedImages(outDir, preview.cadastralRegNo, fileName);
      await removeOldestImages(outDir);
      return bytes;
    } finally {
      await browser.close();
    }
  } catch (err) {
    console.error("Share image generation failed:", err);
    return undefined;
  }
}

async function removeOutdatedImages(outDir: string, cadastralRegNo: string, keep: string): Promise<void> {
  const prefix = `${safeFileId(cadastralRegNo)}-`;
  const names = await readdir(outDir).catch(() => [] as string[]);
  await Promise.all(
    names
      .filter((name) => name.startsWith(prefix) && name !== keep && /^[0-9a-f]{12}\.jpg$/.test(name.slice(prefix.length)))
      .map((name) => rm(join(outDir, name), { force: true })),
  );
}

async function removeOldestImages(outDir: string): Promise<void> {
  const names = (await readdir(outDir).catch(() => [] as string[])).filter((name) => name.endsWith(".jpg"));
  if (names.length <= MAX_STORED_IMAGES) return;
  const dated = await Promise.all(
    names.map(async (name) => ({ name, time: (await stat(join(outDir, name)).catch(() => undefined))?.mtimeMs ?? 0 })),
  );
  dated.sort((a, b) => a.time - b.time);
  await Promise.all(dated.slice(0, names.length - MAX_STORED_IMAGES).map(({ name }) => rm(join(outDir, name), { force: true })));
}

async function buildHtml(preview: ParcelPreview): Promise<string> {
  const map = await renderParcelMapHtml(
    { coordinates: preview.geometry, buildings: preview.buildings, neighbors: preview.neighbors },
    { frame: MAP_FRAME, legend: false, palette: PALETTE },
  );
  const heading = parcelPlace(preview) ?? "Žemės sklypas";
  const facts = [
    typeof preview.areaHa === "number" ? `${formatValue(preview.areaHa)} ha` : "",
    preview.landUse ?? "",
  ].filter(Boolean);
  const detail = ["Kad. Nr. " + preview.cadastralRegNo, ...facts].join(" · ");

  return `<!doctype html>
<html lang="lt">
  <head>
    <meta charset="UTF-8" />
    <link rel="preconnect" href="https://fonts.googleapis.com" />
    <link rel="preconnect" href="https://fonts.gstatic.com" crossorigin />
    <link href="https://fonts.googleapis.com/css2?family=Red+Hat+Display:wght@600&family=Red+Hat+Text:wght@400;500&display=swap" rel="stylesheet" />
    <style>
      * { box-sizing: border-box; margin: 0; }
      body { position: relative; width: ${IMAGE_WIDTH}px; height: ${IMAGE_HEIGHT}px; overflow: hidden; background: #f2efe9; font-family: "Red Hat Text", "Liberation Sans", "Noto Sans", Arial, sans-serif; color: ${BRAND.ink}; }
      .parcel-map__frame { position: relative; overflow: hidden; }
      .parcel-map__frame img { position: absolute; width: 256px; height: 256px; }
      .parcel-map__frame svg { position: absolute; inset: 0; }
      .parcel-map__scale { display: none; }
      .parcel-map__attribution { position: absolute; right: 8px; top: 6px; padding: 1px 6px; background: rgba(255, 253, 250, 0.85); font-size: 12px; }
      .label { position: absolute; left: ${(IMAGE_WIDTH - LABEL_WIDTH) / 2}px; bottom: ${LABEL_BOTTOM}px; width: ${LABEL_WIDTH}px; padding: 12px 22px 16px; text-align: center; border: 1px solid ${BRAND.rule}; border-top: 5px solid ${BRAND.accent}; border-radius: 10px; background: ${BRAND.plate}; box-shadow: 0 1px 2px rgba(35, 30, 27, 0.08), 0 14px 28px -16px rgba(35, 30, 27, 0.4); }
      .label__brand { font: 600 17px "Red Hat Display", "Red Hat Text", sans-serif; color: ${BRAND.accent}; }
      .label__title { margin-top: 2px; font: 600 32px/1.15 "Red Hat Display", "Red Hat Text", sans-serif; letter-spacing: -0.02em; display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical; overflow: hidden; }
      .label__detail { margin-top: 4px; font-size: 20px; color: ${BRAND.muted}; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
    </style>
  </head>
  <body>
    ${map}
    <div class="label">
      <div class="label__brand">${escapeHtml(SITE_NAME)}</div>
      <div class="label__title">${escapeHtml(heading)}</div>
      <div class="label__detail">${escapeHtml(detail)}</div>
    </div>
  </body>
</html>`;
}
