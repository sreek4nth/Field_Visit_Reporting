# P3.1 Implementation Notes — Firebase-first Conversion

Baseline: accepted P03 (`b0ba49d`, tag `p03-validated`, migration head `20261123142300_P02_Visits`).
Operation, data and state map: `docs/P031_OPERATION_MAP.md`. Commands and deployment order: `docs/P031_RUNBOOK.md`.

## What changed
- **Backend**: one TypeScript Cloud Function `api` (Express, 2nd gen, `asia-south1`) serves the unchanged `/api/v1` contract
  and `/health` behind Firebase Hosting rewrites. Source: `functions/src` (access, accounts, places, visits, reports, time, values).
- **Identity**: Firebase Authentication (email/password). Firebase UID = business account ID. Role, team and state are read from
  Firestore `accounts/{id}` on every request; ID tokens are verified with revocation checks.
- **Data**: Cloud Firestore collections `teams, accounts, accountEmails, activations, auditEvents, places, visits, visitSubmissions` (plus `rateLimits`).
  `firestore.rules` denies all client access; only the function (Admin SDK) reads and writes. `firestore.indexes.json` has the four
  `visits` range indexes used by history and reports.
- **PWA**: views, routes and labels unchanged. `src/firebase.ts` (one environment per build mode) and the request adapter in
  `src/api.ts` (bearer ID token instead of cookie + CSRF; Firebase sign-in/sign-out). Setup shows **New activation link** for imported
  active executives without a credential.
- **Operator tool** `tools/fv-admin.mjs`: `bootstrap-owner`, `set-owner-password`, `import` (dry run, stable IDs, rejects, conflicts,
  rerun-safe), `reconcile` (per entity and team, field by field).
- **Tests** `tests/firebase`: `f031-acceptance.mjs` (lifecycle, isolation incl. direct Firestore denial, visit retry/concurrency,
  reports) and `f031-migration.mjs` (import rehearsal + report/CSV/detail parity with the running P03 API).

## Behaviour kept
Account states and audit actions; activation with one-time hashed tokens, 24 h expiry, reissue, concurrent-redemption safety;
deactivation ending existing sessions; team scoping (404 for other teams' IDs, 403 for wrong role); P02 visit validation, request
fingerprint (byte-identical to .NET, incl. tick precision and round-trip doubles), one visit per team/executive/submission,
replay-before-place-check, 409 conflicts; team-timezone business day; P03 report filters, totals, groups, paging order, detail,
and byte-identical CSV (BOM, CRLF, quoting, formula neutralization, local offset times).

## Deliberate differences
- No cookies, so no CSRF token: `GET /session/csrf` and `request_verification_failed` are gone; requests without a token are 401.
- Sign-in throttling is Firebase Authentication's own protection (`too_many_attempts`); the Auth emulator does not throttle.
  The public activation endpoint keeps its own per-minute limits, shared by all function instances through Firestore
  `rateLimits` documents: per caller address (20/min production, 60/min emulator; stored only as a hash) and per activation
  link (10/min), which no request header can influence. Counters use atomic increments (no contention aborts); a simultaneous
  burst may be refused slightly early (over-counting is the safe direction), and a request is refused if a counter cannot be
  updated.
- **Caller address (review item 1)**: `X-Forwarded-For` is caller-controlled on the left; Google's front end and Firebase Hosting
  append on the right. `functions/src/client-address.ts` uses only the rightmost `FORWARDED_TRUSTED_ENTRIES` entries
  (0 = ignore the header; emulators pass it through unchanged). Express `trust proxy` is off. Production starts at 1 (safe:
  can only group callers together); P3.2 measures the real chain (`activation_attempt` log line, entry count only) and sets
  the exact value. Verified by F031-03: forged headers on every request do not bypass either limit.
- Imported accounts get no password hash; owners use `set-owner-password`, executives a new link (`account_reactivated` audit).
  Open P03 invitations are closed at import because their links point at the old host.
- Anonymous requests with a non-UUID ID get 401 (authentication runs before the ID check); signed-in requests still get 404.

## Known limits (pilot scale)
- Local Functions emulator: a large simultaneous burst (70 requests at once) times out at the Hosting emulator (504);
  F031 sends bursts in waves of 5. A realistic concurrency check against the hosted pilot is part of P3.2 (review item 3).
- Place lookup loads the team's active places and filters in the function (no Firestore substring search).
- A report request reads the keys of all matching visits (range capped at 366 days) to give exact totals and groups.

## Not in P3.1
Cloud deployment, tester links, native Android, new features, durable offline write queue (P3.2 / later).
The ASP.NET Core API stays in `src/FieldVisit.Api` as the P03 comparison baseline and import source until P3.2 is accepted.