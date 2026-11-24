// One foreground location reading per save attempt (Set 02 05_Architecture_and_Platform.md, Location).
// No tracking, no maps, no caching of earlier readings.

export type LocationFailure = 'denied' | 'unavailable' | 'timeout' | 'unsupported';

export type LocationResult =
  | { ok: true; latitude: number; longitude: number; accuracyMetres: number }
  | { ok: false; reason: LocationFailure };

export const LOCATION_TIMEOUT_MS = 10_000;

export function readLocationOnce(timeoutMs = LOCATION_TIMEOUT_MS): Promise<LocationResult> {
  if (!('geolocation' in navigator) || !window.isSecureContext) {
    return Promise.resolve({ ok: false, reason: 'unsupported' });
  }

  return new Promise((resolve) => {
    let settled = false;
    const finish = (result: LocationResult) => {
      if (settled) return;
      settled = true;
      window.clearTimeout(guard);
      resolve(result);
    };

    // Some browsers never call back when a permission prompt is ignored; this keeps the save bounded.
    const guard = window.setTimeout(() => finish({ ok: false, reason: 'timeout' }), timeoutMs + 2_000);

    navigator.geolocation.getCurrentPosition(
      (position) => {
        const { latitude, longitude, accuracy } = position.coords;
        if ([latitude, longitude, accuracy].every(Number.isFinite)) {
          finish({ ok: true, latitude, longitude, accuracyMetres: accuracy });
        } else {
          finish({ ok: false, reason: 'unavailable' });
        }
      },
      (error) => {
        const reason: LocationFailure =
          error.code === error.PERMISSION_DENIED ? 'denied'
            : error.code === error.TIMEOUT ? 'timeout'
              : 'unavailable';
        finish({ ok: false, reason });
      },
      { enableHighAccuracy: true, timeout: timeoutMs, maximumAge: 0 },
    );
  });
}

export const locationFailureMessages: Record<LocationFailure, string> = {
  denied: 'Location permission is blocked for this app. Allow location in your browser settings and retry, or save without location.',
  unavailable: 'Your location could not be found. Check that device location is turned on and retry, or save without location.',
  timeout: 'Getting your location took too long. Retry, or save without location.',
  unsupported: 'This browser cannot read your location here. Save without location, or open the app over HTTPS.',
};