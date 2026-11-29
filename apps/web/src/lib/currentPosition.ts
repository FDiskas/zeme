// The reader's own location from the browser, written as the GPS coordinates
// the search reads ("54.68632, 25.28576"; five decimals ≈ 1 m).
//
// Two requests run side by side: a precise one (GPS) and a rough one (Wi-Fi or
// cell). A computer without GPS may never answer the precise one, so waiting on
// it alone ends in a timeout; the rough fix is kept as the fallback.

const COORDINATE_DECIMALS = 5;
const PRECISE_TIMEOUT_MS = 10_000;
const ROUGH_TIMEOUT_MS = 15_000;
// Once a rough fix is in, the precise one gets this much longer before the rough one is used.
const PRECISE_GRACE_MS = 3_000;
// A fix from the last minute is still where the reader stands.
const MAX_FIX_AGE_MS = 60_000;
// Coarser than this (a Wi-Fi or cell estimate), the parcel found may be a neighbour's.
export const ROUGH_ACCURACY_M = 50;

export interface LocatedPosition {
  coordinates: string;
  accuracyM: number;
}

export const canLocate = (): boolean => typeof navigator !== "undefined" && "geolocation" in navigator;

export function locateCurrentPosition(): Promise<LocatedPosition> {
  return new Promise((resolve, reject) => {
    let settled = false;
    let roughFix: LocatedPosition | null = null;
    let graceTimer: ReturnType<typeof setTimeout> | undefined;
    const errors: GeolocationPositionError[] = [];

    const finish = (outcome: () => void) => {
      if (settled) return;
      settled = true;
      clearTimeout(graceTimer);
      outcome();
    };

    const onError = (error: GeolocationPositionError) => {
      if (error.code === error.PERMISSION_DENIED) {
        finish(() => reject(new Error(locateErrorText(error))));
        return;
      }
      errors.push(error);
      if (roughFix) {
        const fix = roughFix;
        finish(() => resolve(fix));
      } else if (errors.length === 2) {
        finish(() => reject(new Error(locateErrorText(errors[0]))));
      }
    };

    navigator.geolocation.getCurrentPosition(
      (position) => finish(() => resolve(toLocated(position))),
      onError,
      { enableHighAccuracy: true, timeout: PRECISE_TIMEOUT_MS, maximumAge: MAX_FIX_AGE_MS },
    );

    navigator.geolocation.getCurrentPosition(
      (position) => {
        const fix = toLocated(position);
        if (fix.accuracyM <= ROUGH_ACCURACY_M || errors.length > 0) {
          finish(() => resolve(fix));
          return;
        }
        roughFix = fix;
        graceTimer = setTimeout(() => finish(() => resolve(fix)), PRECISE_GRACE_MS);
      },
      onError,
      { enableHighAccuracy: false, timeout: ROUGH_TIMEOUT_MS, maximumAge: MAX_FIX_AGE_MS },
    );
  });
}

function toLocated({ coords }: GeolocationPosition): LocatedPosition {
  return {
    coordinates: `${coords.latitude.toFixed(COORDINATE_DECIMALS)}, ${coords.longitude.toFixed(COORDINATE_DECIMALS)}`,
    accuracyM: Math.round(coords.accuracy),
  };
}

function locateErrorText(error: GeolocationPositionError): string {
  switch (error.code) {
    case error.PERMISSION_DENIED:
      return "Naršyklė neleido nustatyti vietos. Leiskite tai naršyklės nustatymuose ir bandykite dar kartą.";
    case error.TIMEOUT:
      return "Vietos nustatymas užtruko per ilgai. Bandykite dar kartą, geriausia lauke.";
    default:
      return "Vietos nustatyti nepavyko. Įjunkite vietos nustatymą įrenginyje arba įveskite adresą.";
  }
}
