import type { VisitDetail } from './api';

/**
 * Google Maps URL for a visit's recorded position, or null when there is no valid captured position.
 * Uses the documented Maps URLs format (api=1 search), which needs no API key. Nothing is fetched here:
 * the URL is only followed when the owner clicks the link.
 */
export function mapsUrlForCapturedLocation(location: VisitDetail['location'] | null | undefined): string | null {
  if (!location) return null;
  const { status, latitude, longitude } = location;
  if (
    status !== 'captured' ||
    typeof latitude !== 'number' || typeof longitude !== 'number' ||
    !Number.isFinite(latitude) || !Number.isFinite(longitude) ||
    Math.abs(latitude) > 90 || Math.abs(longitude) > 180
  ) return null;
  return 'https://www.google.com/maps/search/?api=1&query=' + encodeURIComponent(`${latitude},${longitude}`);
}