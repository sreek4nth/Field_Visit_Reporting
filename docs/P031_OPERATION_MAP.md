# P3.1 Operation Map — P03 (ASP.NET Core + PostgreSQL) → Firebase

Baseline: P03 commit `b0ba49d` (tag `p03-validated`), migration head `20261123142300_P02_Visits`.
Target: Firebase Authentication + Cloud Firestore + Cloud Functions (TypeScript, 2nd gen, region `asia-south1`) + Firebase Hosting.
The React PWA keeps its views, routes and labels. Only the session and request adapter changes.

## 1. Architecture

| Concern | P03 | Firebase (P3.1) |
|---|---|---|
| Static PWA | ASP.NET static files (`wwwroot`) | Firebase Hosting (`src/field-visit-web/dist`) |
| API | ASP.NET minimal APIs `/api/v1/*`, `/health` | One HTTPS function `api` (Express) behind Hosting rewrites for `/api/**` and `/health` — same paths, payloads, status codes and Problem Details `code` values |
| Identity | ASP.NET Identity, cookie `fv.session`, antiforgery `fv.csrf` | Firebase Auth email/password; ID token sent as `Authorization: Bearer`; no cookies, so no CSRF token |
| Business account | `accounts` row | `accounts/{accountId}`; Firebase UID **=** business account ID (stable mapping, also stored as `authUid`) |
| Role, team, state | Reloaded from PostgreSQL on every request + security stamp | Reloaded from Firestore on every request; ID token verified with revocation check |
| Data | PostgreSQL tables, FKs, check constraints | Firestore collections (plus `rateLimits` for the activation limiter); integrity enforced in function transactions; client access denied by rules |
| Sign-in throttling | ASP.NET rate limiter + Identity lockout | Firebase Auth built-in abuse protection (`auth/too-many-requests` → 429 `too_many_attempts`); activation redeem keeps its own per-minute limits (per caller address and per activation link), shared by all function instances through Firestore `rateLimits`; the caller address uses only `X-Forwarded-For` entries appended by Google/Firebase (`FORWARDED_TRUSTED_ENTRIES`), never caller-written ones |
| Operator CLI | `dotnet FieldVisit.Api.dll bootstrap-owner` | `node tools/fv-admin.mjs bootstrap-owner` (Admin SDK) |

## 2. Endpoint map

All routes keep the P03 path under `/api/v1`. "Account check" = verified ID token → `accounts/{uid}` active → role.

| P03 endpoint | Access | Firebase implementation | Notes |
|---|---|---|---|
| `GET /health` | public | `api` → `Healthy` | unchanged |
| `GET /api/v1/status` | public | `api` → `{service, status}` | unchanged |
| `GET /api/v1/session/csrf` | public | **removed** | bearer tokens are not sent automatically, so CSRF protection is not needed |
| `POST /api/v1/session` | public | **client**: `signInWithEmailAndPassword` then `GET /session` | Auth errors map to 401 `invalid_credentials` / 429 `too_many_attempts` |
| `GET /api/v1/session` | any active account | `api` `GET /session` | same JSON; 401 `not_signed_in` / `session_ended` |
| `DELETE /api/v1/session` | any | **client**: `signOut()` | |
| `POST /api/v1/activations/redeem` | public | `api` → `accounts.redeem` | claim → Auth user → commit, see §4 |
| `GET /api/v1/places?q=` | owner, executive | `api` → `places.search` | active places of own team, literal case-insensitive contains, name order, max 100 |
| `GET /api/v1/admin/executives` | owner | `accounts.listExecutives` | adds `needsNewLink` for imported accounts without a credential |
| `POST /api/v1/admin/executives` | owner | `accounts.provision` | account + email key + invitation + audit in one transaction |
| `POST /api/v1/admin/executives/{id}/activation` | owner | `accounts.reissue` | pending, or imported active account without a credential |
| `POST /api/v1/admin/executives/{id}/deactivate` | owner | `accounts.deactivate` | Firestore state + audit in one transaction, then Auth disable + token revocation (repeatable) |
| `GET/POST /api/v1/admin/places`, `PUT /admin/places/{id}`, `POST /admin/places/{id}/deactivate` | owner | `places.*` | same validation and responses |
| `POST /api/v1/visits` | executive | `visits.submit` | transaction on submission key, see §5 |
| `GET /api/v1/visits/mine/today` | executive | `visits.mineToday` | team timezone business day |
| `GET /api/v1/reports/visits` | owner | `reports.report` | one filter definition; read-only transaction snapshot |
| `GET /api/v1/reports/visits/export` | owner | `reports.export` | same CSV bytes as P03 |
| `GET /api/v1/reports/visits/{id}` | owner | `reports.detail` | coordinates and accuracy only here |
| unknown `/api/v1/*`, non-UUID `{id}` | — | 404 `not_found` | matches ASP.NET route constraints |

## 3. Data map (PostgreSQL → Firestore)

IDs are kept unchanged (UUID strings). Timestamps are Firestore `Timestamp` (microsecond precision, same as PostgreSQL `timestamptz`).

| PostgreSQL | Firestore document | Fields |
|---|---|---|
| `teams` | `teams/{id}` | `name`, `timeZone`, `createdAtUtc` |
| `accounts` (Identity columns dropped except email) | `accounts/{id}` | `teamId`, `role`, `status`, `displayName`, `email`, `emailKey` (upper-invariant, as Identity `NormalizedEmail`), `createdAtUtc`, `activatedAtUtc`, `deactivatedAtUtc`, `authUid` (null until a Firebase credential exists), `openInvitationExpiresAtUtc` |
| unique `NormalizedEmail` | `accountEmails/{encodeURIComponent(emailKey)}` | `accountId` — created in the same transaction as the account |
| `activations` | `activations/{tokenDigest}` | `id`, `teamId`, `accountId`, `createdAtUtc`, `expiresAtUtc`, `consumedAtUtc`, `invalidatedAtUtc`, `claim` |
| `access_audit_events` | `auditEvents/{id}` | `teamId`, `actorAccountId`, `targetAccountId`, `action`, `occurredAtUtc` |
| `places` | `places/{id}` | `teamId`, `name`, `type`, `isActive`, `createdAtUtc`, `updatedAtUtc` |
| `visits` | `visits/{id}` | `teamId`, `executiveId`, `placeId`, `submissionId`, `requestFingerprint`, `recordedPlaceName`, `recordedPlaceType`, `outcome`, `note`, `visitedAtUtc`, `receivedAtUtc`, `locationStatus`, `latitude`, `longitude`, `accuracyMetres` |
| unique `(TeamId, ExecutiveId, SubmissionId)` | `visitSubmissions/{teamId}_{executiveId}_{submissionId}` | `visitId`, `requestFingerprint` — created in the same transaction as the visit |
| composite FKs `(TeamId, ExecutiveId)`, `(TeamId, PlaceId)` | — | checked inside the save transaction; import validates and rejects broken references |
| check constraints (values, location shape, note length) | — | validated by the function before any write; import validates and rejects |
| PostgreSQL password hashes | **not migrated** | Firebase Auth cannot verify ASP.NET Identity PBKDF2-HMAC-SHA512 hashes; see §6 |

Indexes: `firestore.indexes.json` covers every report and history query shape (team / executive / recorded place type + visit time range, newest first).

## 4. Account states and lifecycle

States are unchanged: `pending_activation`, `active`, `inactive`. Access requires `status = active` **and** a Firebase credential (`authUid`).

| Operation | Steps (each Firestore transaction also writes its audit event) | Safe-state rule |
|---|---|---|
| Bootstrap owner (operator) | team + owner account + email key + audit `owner_provisioned`; then Auth user `uid = accountId` | owner has no access until the Auth user exists |
| Provision executive | account `pending_activation` + email key + `activations/{digest}` + audit `executive_provisioned` | duplicate email → 409 `duplicate_account` |
| Reissue | invalidate open activations + new activation + audit `invitation_reissued` | active (with credential) → 409 `activation_reissue_ineligible` |
| Redeem | (1) claim the activation for 60 s; (2) create or update the Auth user with the password; (3) re-check claim and state, consume, set `active` + `authUid`, audit `account_activated` | concurrent redeem: one 204, others 400 `invalid_activation`; failure after (1) releases at claim expiry; deactivation between steps aborts and disables the Auth user |
| Deactivate | `inactive` + invalidate open activations + audit `executive_deactivated`; then Auth `disabled` + `revokeRefreshTokens` (also re-applied on repeat) | stale ID tokens fail at once on the per-request account check (`session_ended`) |
| Sign-in | Firebase Auth, then `GET /session` | non-active or credential-less account → signed out, `invalid_credentials` |

## 5. Visit integrity

- Validation, normalization and the request fingerprint are byte-for-byte the P02 rules (`v1`, place ID, outcome, note, .NET ticks, status, round-trip doubles → SHA-256), so a replay of a submission made before migration still matches.
- One transaction reads `visitSubmissions/{team}_{executive}_{submission}`, the account and the place, then creates the visit and the submission key.
  Existing key: same fingerprint → 200 original visit; different → 409 `submission_conflict`. Replays are answered before the place check.
- Concurrent first saves: Firestore serializes on the submission key; a lost race (`ALREADY_EXISTS`) re-reads and replays.
- Receipt time is set once by the server and never changed by a replay.

## 6. Credentials for imported accounts

Imported accounts keep their ID, team, role and status, but get **no Firebase credential** (`authUid = null`):
- Owners: operator runs `fv-admin.mjs set-owner-password` (controlled reset; password from an environment variable).
- Executives: owner uses **New link** in Setup (`needsNewLink`), and the executive sets a new password through the normal activation page. The account stays `active` and history is unchanged; audit `account_reactivated`.
- Inactive accounts stay inactive and get no credential.

## 7. Errors (unchanged codes)

`validation_failed` 400 · `invalid_activation` 400 · `not_signed_in` / `session_ended` / `invalid_credentials` 401 · `forbidden` 403 · `not_found` 404 ·
`duplicate_account` / `activation_reissue_ineligible` / `place_inactive` / `submission_conflict` 409 · `too_many_attempts` 429.
Removed with cookies: `request_verification_failed` (requests without a bearer token are 401).