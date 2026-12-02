# P3.2-RN Google Maps Location Link (GML) — Notes

Brief: "Google Maps Location Enhancement" (post-UAT improvement). Branch `p32rn-maps-link` from `98afbba`
(`p32-render-neon-uat`). **Not deployed**: hosted baseline stays `4608ffd` until review acceptance.

## Change (frontend only)
| File | Change |
|---|---|
| `src/field-visit-web/src/mapsLink.ts` (new) | Pure helper `mapsUrlForCapturedLocation`: returns a Google Maps URL (`/maps/search/?api=1&query=<lat>,<lng>`, URL-encoded) only when status is `captured` and latitude/longitude are finite numbers within ±90 / ±180; otherwise `null` |
| `src/field-visit-web/src/OwnerReports.tsx` | Owner Visit Detail only: "View on Google Maps" link below the existing coordinates and accuracy. Built from the detail loaded for the current visit ID. Real anchor, `target="_blank"`, `rel="noopener noreferrer"`, accessible label |
| `src/field-visit-web/src/styles.css` | `.maps-link`: existing green palette, 44 px touch target, visible keyboard focus |
| `tests/acceptance/gml-maps-link.mjs` (new), `tests/acceptance/package.json` | Helper checks, `npm run test:gml` (Node 22.6+, `--experimental-strip-types`) |

No API, database, GPS capture, visit save, report, CSV, authorization, CSRF or idempotency change. No API key,
SDK, iframe or automatic map request: Google Maps is contacted only when the owner clicks. Unavailable location keeps
"No coordinates were recorded for this visit." with no link. No "verified visit" label.

## Results (local, 2 Dec 2026)
| ID | Result |
|---|---|
| GML-01 | Pass — captured visit shows the link; Google Maps pin at the recorded 12.971600, 77.594600 (fictional test point) |
| GML-02 | Pass — unavailable visit shows the original message, no link |
| GML-03 | Pass — 15/15 helper checks (valid, negative, edge ±90/±180, zero; unavailable, null, NaN, ±Infinity, out of range, string values, missing location → no URL) |
| GML-04 | Pass — link uses the opened visit's coordinates |
| GML-05 | Pending — installed Android PWA on hosted HTTPS, after review acceptance and deploy |
| GML-06 | Pass — desktop Chrome: visible focus outline, Enter opens a new tab; narrow phone width (Pixel 9 emulation) without clipping |
| GML-07 | Server unchanged: P03 A08 re-run passed (executive 403, anonymous 401, cross-team 404). Hosted re-check after deploy |
| GML-08 | Pass — web build (tsc + vite); P01 60/60, P02 46/46, P03 40/40 against the local API |

## Deploy and rollback (after acceptance)
Merge `p32rn-maps-link` into `p32-render-neon-uat`, Render Manual Deploy, then GML-05 and GML-07 on the hosted site.
Rollback: Render → Rollback to the `4608ffd` deploy. No data or migration involved.
