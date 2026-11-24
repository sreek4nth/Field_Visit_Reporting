# P03 Implementation Notes — Owner Reporting, Filters and CSV

## Scope delivered
- `GET /api/v1/reports/visits` — owner summary (total, by local day, by executive) and paged rows.
- `GET /api/v1/reports/visits/{id}` — owner visit detail, including coordinates, accuracy and receipt time.
- `GET /api/v1/reports/visits/export` — CSV of every matching row, independent of paging.
- Owner screens: Reports (default after sign-in) and Setup tabs; Today, custom date range, executive and place-type filters,
  totals, groups, paged rows, visit detail, Download CSV.
- No database migration: P02's (team, visit time) and (team, executive, visit time) indexes cover reporting.

## One filter definition
- `ReportService.ParseFilterAsync` validates `from`, `to`, `executiveId`, `placeType` once; `Matching()` is the only visit query
  and is shared by summary, rows and CSV. Always scoped to the signed-in owner's team.
- Omit both dates for Today. Inclusive local dates become a half-open UTC range in the team timezone (Asia/Kolkata):
  [local midnight of `from`, local midnight of `to` + 1 day).
- Executive filter must name an executive in the owner's team, active or inactive; otherwise 404.
- Place-type filter uses the recorded place type, so later place edits do not move history.
- Range limited to 366 days; page size 1–100 (default 50). Invalid input is 400 `validation_failed` with field errors.
- Order: visit time newest first, then visit ID. Summary, groups and page rows are read in one repeatable-read snapshot.

## CSV
- Columns: visit_id, visit_datetime (local ISO 8601 with offset), executive, place, place_type, outcome, note, location_status.
- UTF-8 with BOM, CRLF, RFC 4180 quoting. User-entered text starting with = + - @ tab or CR gets a leading apostrophe.
- No coordinates, accuracy or email. Built completely before sending, so a failure is visible rather than a truncated file.
- The web app downloads the whole file before saving it and reports an interrupted download as a failure.

## Today refresh
- Foreground polling every 25 s on page 1, refresh on window focus / tab visible, manual Refresh.
- Failed refresh keeps filters and the last result, marked stale with the time of the last good result.
- Custom ranges are historical and do not poll. Report data and CSV are never cached by the service worker (`/api` excluded).

## Access
- All report routes are owner-only (`RequireAccount(Owner)`): executive 403, anonymous 401, other team's IDs 404. Responses are no-store.

## Tests
- `tests/acceptance/p03-acceptance.mjs` (`npm.cmd run test:p03`): A06, A07, A08, R03. Writes `p03-evidence.json` and `p03-sample.csv`.
- Historical fixture (17 and 19–21 Nov 2026) is inserted directly into the database because those times are outside the API's
  7-day acceptance window; today's visit goes through the API.

## Open
- A09 (installed PWA on a real Android phone over HTTPS) needs a hosted HTTPS environment; planned for P3.2 (Firebase deployment).

## Not in P03 (per instructions)
Signed Android release, maps, background location, offline visit submission, administrative expansion, unrelated analytics, Firebase.