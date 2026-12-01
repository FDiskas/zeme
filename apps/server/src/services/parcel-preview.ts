import { parcelReportSchema, type ParcelReport } from "@zeme/shared";
import { prisma } from "../db";
import { resolveAddressFromBiip, resolveParcelFromBiip } from "./biip-service";
import { hasUsableGeometry, isPlaceholderAddress } from "./report-service";
import { getReportMetrics } from "./report-summary";

// What is known of a parcel without building its report (some twenty registry
// queries): enough for a shared link's title, description and picture, and for
// a crawler. It comes from the saved report, else from the parcel the search
// saved (address and outline), else from one BIIP lookup.

export interface ParcelPreview {
  cadastralRegNo: string;
  // Empty for a parcel without a known street address.
  address: string;
  hasStreetAddress?: boolean;
  locality?: string;
  geometry: ParcelReport["coordinates"];
  buildings?: ParcelReport["buildings"];
  neighbors?: ParcelReport["neighbors"];
  areaHa?: number;
  landUse?: string;
  buildingsCount?: number;
  // The full report, when it is saved.
  report?: ParcelReport;
}

export async function loadParcelPreview(cadastralRegNo: string): Promise<ParcelPreview | undefined> {
  const row = await prisma.parcelReport.findUnique({
    where: { cadastralRegNo },
    select: { address: true, coordinates: true, reportData: true },
  });
  if (row) {
    const report = parseReport(row.reportData);
    if (report) return previewOfReport(report);
    const geometry = parseGeometry(row.coordinates);
    if (geometry) {
      return { cadastralRegNo, address: isPlaceholderAddress(row.address) ? "" : row.address, geometry };
    }
  }
  return previewFromBiip(cadastralRegNo);
}

function previewOfReport(report: ParcelReport): ParcelPreview {
  const metrics = getReportMetrics(report);
  return {
    cadastralRegNo: report.cadastralRegNo,
    address: report.address,
    hasStreetAddress: report.hasStreetAddress,
    locality: report.locality,
    geometry: report.coordinates,
    buildings: report.buildings,
    neighbors: report.neighbors,
    areaHa: typeof metrics.areaHa === "number" ? metrics.areaHa : undefined,
    landUse: typeof metrics.landUse === "string" && metrics.landUse ? metrics.landUse : undefined,
    buildingsCount: typeof metrics.buildingsCount === "number" ? metrics.buildingsCount : undefined,
    report,
  };
}

function parseReport(reportData: string): ParcelReport | undefined {
  if (!reportData || reportData === "{}") return undefined;
  try {
    const parsed = parcelReportSchema.safeParse(JSON.parse(reportData));
    return parsed.success ? parsed.data : undefined;
  } catch {
    return undefined;
  }
}

function parseGeometry(coordinates: string): ParcelReport["coordinates"] | undefined {
  try {
    const parsed = parcelReportSchema.shape.coordinates.safeParse(JSON.parse(coordinates));
    return parsed.success && hasUsableGeometry(parsed.data) ? parsed.data : undefined;
  } catch {
    return undefined;
  }
}

// A parcel nobody has searched for yet: a link to it shared before its page
// was ever opened.
async function previewFromBiip(cadastralRegNo: string): Promise<ParcelPreview | undefined> {
  const parcel = await resolveParcelFromBiip(cadastralRegNo);
  if (!parcel) return undefined;
  const address = (await resolveAddressFromBiip(parcel.ewkt))?.fullAddress ?? "";
  return {
    cadastralRegNo: parcel.cadastralRegNo,
    address,
    geometry: parcel.geometry,
    areaHa: parcel.areaHa || undefined,
    landUse: parcel.purposeName || undefined,
  };
}
