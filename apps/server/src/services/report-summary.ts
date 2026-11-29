import type { ParcelReport } from "@zeme/shared";

// The parcel's headline numbers and their plain-HTML rendering, shared by the
// PDF report and the summary search engines read on a parcel page.

type ReportPanel = ParcelReport["reportPanels"][number];

export function escapeHtml(value: unknown): string {
  return String(value)
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

export function formatDate(value: string): string {
  const parsed = new Date(value);
  if (Number.isNaN(parsed.getTime())) return value;

  return new Intl.DateTimeFormat("lt-LT", {
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
  }).format(parsed);
}

export function formatValue(value: unknown): string {
  if (value == null) return "-";
  if (typeof value === "number") {
    return new Intl.NumberFormat("lt-LT", { maximumFractionDigits: 2 }).format(value);
  }

  if (typeof value === "boolean") return value ? "Taip" : "Ne";
  if (typeof value === "string") {
    if (!value) return "-";
    if (/^\d{4}-\d{2}-\d{2}T/.test(value) || /^\d{4}-\d{2}-\d{2}$/.test(value)) {
      return formatDate(value);
    }
    return value;
  }

  if (Array.isArray(value)) {
    const items = value.map((item) => formatValue(item)).filter((item) => item !== "-");
    return items.length > 0 ? items.join(", ") : "-";
  }

  return JSON.stringify(value);
}

export function getPanel(report: ParcelReport, key: string): ReportPanel | undefined {
  return report.reportPanels.find((panel) => panel.key === key);
}

export function getFirstItem(report: ParcelReport, key: string): Record<string, unknown> | undefined {
  return getPanel(report, key)?.items[0];
}

export function getReportMetrics(report: ParcelReport) {
  const boundary = getFirstItem(report, "biip-boundary");
  const ospSummary = getFirstItem(report, "osp-parcel-summary");
  const pollution = getPanel(report, "osp-pollution-risks");
  const restrictions = getPanel(report, "szns-restrictions");
  const heritage = getPanel(report, "kvr-heritage");

  return {
    areaHa: boundary?.areaHectares ?? ospSummary?.registeredAreaHa,
    landUse: boundary?.landUse,
    municipality: boundary?.municipality ?? ospSummary?.municipality,
    eldership: ospSummary?.eldership,
    buildingsCount:
      report.buildings?.length ??
      (typeof ospSummary?.buildingsCount === "number" ? ospSummary.buildingsCount : undefined),
    addressesCount: typeof ospSummary?.addressesCount === "number" ? ospSummary.addressesCount : undefined,
    protectedAreaOverlapPercentage: ospSummary?.protectedAreaOverlapPercentage,
    culturalHeritageOverlapPercentage: ospSummary?.culturalHeritageOverlapPercentage,
    pollutionSites: pollution?.items.length ?? 0,
    restrictionsCount: restrictions?.status === "ok" ? restrictions.items.length : undefined,
    heritageCount: heritage?.items.length ?? 0,
  };
}

// Registries write "N/A" where they have no value; a row without one is left out.
const NO_VALUE = new Set(["-", "n/a"]);

export function renderSummaryRow(label: string, value: unknown): string {
  const formatted = formatValue(value);
  if (NO_VALUE.has(formatted.trim().toLowerCase())) return "";
  return `<tr><th>${escapeHtml(label)}</th><td>${escapeHtml(formatted)}</td></tr>`;
}

export function renderSummaryTable(rows: string[]): string {
  const body = rows.filter(Boolean).join("");
  if (!body) return '<p class="empty">Duomenų nepavyko parengti.</p>';
  return `<table class="def-table"><tbody>${body}</tbody></table>`;
}

export function renderParcelSummaryTable(report: ParcelReport): string {
  const metrics = getReportMetrics(report);
  return renderSummaryTable([
    renderSummaryRow("Plotas", metrics.areaHa != null ? `${formatValue(metrics.areaHa)} ha` : null),
    renderSummaryRow("Paskirtis", metrics.landUse),
    renderSummaryRow("Savivaldybė", metrics.municipality),
    renderSummaryRow("Seniūnija", metrics.eldership),
    renderSummaryRow("Pastatai sklype", metrics.buildingsCount),
    renderSummaryRow("Registruoti adresai", metrics.addressesCount),
    renderSummaryRow("Saugomų teritorijų dalis", metrics.protectedAreaOverlapPercentage),
    renderSummaryRow("Kultūros paveldo dalis", metrics.culturalHeritageOverlapPercentage),
  ]);
}
