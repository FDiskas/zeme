// A point on the explore map, carried in its address: /zemelapis?lat=…&lng=…
// The search sends typed coordinates there, so the reader picks the parcel
// themselves instead of trusting whichever parcel lies under a rough point.

export interface MapPoint {
  lat: number;
  lng: number;
}

// Six decimals ≈ 0.1 m, finer than any fix the search receives.
const POINT_DECIMALS = 6;

export const mapPointPath = ({ lat, lng }: MapPoint): string =>
  `/zemelapis?lat=${lat.toFixed(POINT_DECIMALS)}&lng=${lng.toFixed(POINT_DECIMALS)}`;

export function readMapPoint(params: URLSearchParams): MapPoint | null {
  const rawLat = params.get("lat");
  const rawLng = params.get("lng");
  if (rawLat === null || rawLng === null) return null;
  const lat = Number(rawLat);
  const lng = Number(rawLng);
  if (!Number.isFinite(lat) || !Number.isFinite(lng)) return null;
  if (Math.abs(lat) > 90 || Math.abs(lng) > 180) return null;
  return { lat, lng };
}
