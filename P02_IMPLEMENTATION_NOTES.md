# P02 Implementation Notes — Visit Capture and My Visits

## Scope delivered
- Migration `P02_Visits`: new `visits` table. Additive only; P01 tables and data unchanged.
- `POST /api/v1/visits` (executive only): records one visit for the signed-in executive and their team.
- `GET /api/v1/visits/mine/today` (executive only): the executive's own visits for the team's current day (Asia/Kolkata), newest first.
- Executive screen: Record Visit form (place, outcome, optional note) and My Visits list.

## Rules
- Executive and team always come from the session. Identity fields in the body or query are ignored.
- Place must be active and in the executive's team: another team's or unknown place is 404, inactive place is 409 `place_inactive`.
- The place name and type are copied onto the visit when it is first saved, so later renames do not change history.
- Location: `captured` needs latitude [-90, 90], longitude [-180, 180] and accuracy >= 0; `unavailable` must have all three null. Also enforced by a database check.
- Note: trimmed, blank stored as null, max 500 characters.
- Device visit time must be UTC, at most 15 minutes ahead of and at most 7 days behind server receipt. The server sets the receipt time.

## Retry safety
- The app creates a submission ID and the device visit time when Save Visit is pressed and keeps both through location retries.
- The full payload is frozen before sending; "Retry save" resends the identical payload.
- Unique key (team, executive, submission ID) plus a SHA-256 fingerprint of the normalized request:
  - same payload again → 200 with the original visit (receipt time unchanged)
  - changed payload, same ID → 409 `submission_conflict`, stored visit unchanged
  - concurrent first saves → one 201, others 200, one row
- A replay is answered before the place check, so it still returns 200 after the place is deactivated.
- A deactivated executive's session ends, so their replay is refused (401).

## Location (foreground, one reading)
- `getCurrentPosition` with high accuracy, 10 s timeout, no cached reading, plus an app guard at 12 s.
- Denied / unavailable / timeout / unsupported each show "Location unavailable" with Retry location, Save without location, and Back to editing.

## Database safeguards
- Check constraints: outcome, recorded place type, location status, location shape, note length.
- Composite foreign keys (TeamId, ExecutiveId) → accounts and (TeamId, PlaceId) → places, so a visit cannot point at another team's records.

## Tests
- `tests/acceptance/p02-acceptance.mjs` (`npm.cmd run test:p02`): A03, A04, A05 and R02 API checks. Writes `p02-evidence.json` (no tokens or passwords).
- `p01-acceptance.mjs`: place-lookup checks now verify team membership instead of a fixed count, so the P01 suite can be rerun on a database that already holds earlier runs (needed for R02).

## Not in P02 (per instructions)
Owner reports/CSV, hosted pilot, background tracking, maps, offline queue, route integration, Android, Firebase.