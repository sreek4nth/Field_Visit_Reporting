# Field Visit Reporting — P01 access and team setup

P01 builds on the Phase 0 baseline (v0.1.0, `baseline-repomix.md`). It adds PostgreSQL persistence through EF Core migrations, operator bootstrap of the first owner, same-origin browser sessions with request verification, executive invitations and one-time activation, deactivation with an access audit, and the owner's place directory with team-scoped lookup. Visits, location capture, reporting, CSV, the hosted pilot and Android packaging come in later phases.

## Requirements

- .NET 10 SDK, Node.js 22.12 or later, PostgreSQL 15 or later (a disposable local database for development and tests).
- Use fictional accounts and places only.

## Configuration

Settings come from environment variables. Credentials are never kept in source.

| Variable | Purpose |
|---|---|
| `ConnectionStrings__FieldVisit` | Npgsql connection string, for example `Host=localhost;Port=5432;Database=fieldvisit_p01;Username=postgres;Password=…` |
| `FIELDVISIT_BOOTSTRAP_PASSWORD` | Password for `bootstrap-owner` (10–128 characters). It is read from the environment so it never appears in command history. |
| `Access__PublicOrigin` | App origin used in activation links on a hosted environment, for example `https://pilot.example.test`. When empty, the origin of the owner's request is used. |
| `Access__InvitationLifetimeHours` | Invitation lifetime, default 24. |
| `Access__CredentialPermitsPerMinute` | Sign-in and activation attempts per client IP per minute, default 20 for each. |
| `Access__SessionHours` | Sliding session lifetime, default 12. |

On Windows PowerShell, use single quotes: `$env:ConnectionStrings__FieldVisit = 'Host=localhost;…'`. On Command Prompt, use `set "ConnectionStrings__FieldVisit=Host=localhost;…"`. In PowerShell, call `npm.cmd` and `npx.cmd` if script execution is restricted.

## Database migrations

Migrations live in `src/FieldVisit.Api/Data/Migrations`. The local tool manifest pins `dotnet-ef`.

```sh
dotnet tool restore
# Create a migration after a model change (the design-time factory needs no database):
dotnet ef migrations add <Name> --project src/FieldVisit.Api --output-dir Data/Migrations
# Review the SQL before applying it to a shared or pilot database:
dotnet ef migrations script --idempotent --project src/FieldVisit.Api -o .artifacts/migrations.sql
```

The app never migrates on startup. An operator applies migrations with the published app:

```sh
cd .artifacts/app
dotnet FieldVisit.Api.dll migrate
```

`migrate` creates the database if it does not exist, applies pending migrations, and prints the migration head. Running it again reports that the database is up to date. Phase 0 had no database, so the P00 → P01 upgrade is the application of the P01 migration to an empty database.

## Operator bootstrap of a team and its first owner

There is no public registration. The operator creates each team and its first owner:

```sh
export FIELDVISIT_BOOTSTRAP_PASSWORD='…'     # Windows: set "FIELDVISIT_BOOTSTRAP_PASSWORD=…"
dotnet FieldVisit.Api.dll bootstrap-owner --team-name "Team A (fictional)" --time-zone Asia/Kolkata \
  --display-name "Asha Owner" --email owner.a@example.test
```

The command refuses to run with pending migrations, an unknown IANA time zone or an existing email. It records an `owner_provisioned` audit event.

## Run locally

Development (API on 5080, Vite on 5173; the dev server proxies `/api` and `/health`):

```sh
dotnet build FieldVisit.slnx -c Release
dotnet run --project src/FieldVisit.Api --no-launch-profile -- --urls http://127.0.0.1:5080
# second terminal
cd src/field-visit-web && npm ci && npm run dev
```

Production bundle (same as Phase 0, plus `migrate`):

```sh
npm --prefix src/field-visit-web ci
npm --prefix src/field-visit-web run build
dotnet publish src/FieldVisit.Api/FieldVisit.Api.csproj -c Release -o .artifacts/app
mkdir -p .artifacts/app/wwwroot && cp -R src/field-visit-web/dist/. .artifacts/app/wwwroot/
cd .artifacts/app
dotnet FieldVisit.Api.dll migrate
dotnet FieldVisit.Api.dll --urls http://127.0.0.1:5090
```

On Windows, copy the web build with `xcopy /E /I /Y src\field-visit-web\dist .artifacts\app\wwwroot` (works in PowerShell and Command Prompt).

## API (P01)

Paths are relative to `/api/v1`. Every `/api` response sends `Cache-Control: no-store`. Every mutation (including sign-in and activation) needs the `X-CSRF-TOKEN` header from `GET /session/csrf`. Fetch a new token after sign-in, sign-out or activation.

| Method and path | Role | Result |
|---|---|---|
| GET `/session/csrf` | Any | `{ requestToken }` |
| POST `/session` | Anonymous | 200 account context, or 401 `invalid_credentials` (same for unknown, wrong, pending and inactive) |
| GET `/session` | Both | `{ accountId, displayName, role, teamId, timeZone }` |
| DELETE `/session` | Both | 204 |
| POST `/activations/redeem` | Anonymous | 204, or 400 `invalid_activation` (unknown, used, replaced or expired) |
| GET `/admin/executives` | Owner | Own-team executives including inactive |
| POST `/admin/executives` | Owner | 201 with pending executive and one-time `activationUrl`; 409 `duplicate_account` |
| POST `/admin/executives/{id}/activation` | Owner | New `activationUrl`, previous invitations invalidated; 409 if not pending |
| POST `/admin/executives/{id}/deactivate` | Owner | 204; repeat is 204 with no new audit |
| GET `/places?q=` | Both | Active own-team places matching the text, sorted by name and ID |
| GET, POST `/admin/places`; PUT `/admin/places/{id}`; POST `/admin/places/{id}/deactivate` | Owner | Own-team place management |

Errors are Problem Details with a stable `code`: 400 `validation_failed` (with `errors`), 401 `not_signed_in` / `session_ended`, 403 `forbidden` / `request_verification_failed`, 404 `not_found` (also for other teams' IDs), 409, 429 `too_many_attempts`.

Access rules: role and team come from the account row on every protected request. A deactivated account loses access on existing sessions immediately. Invitation tokens are 256-bit random values sent only in the link fragment and stored as SHA-256 digests. Provisioning, reissue, activation and deactivation each write an `access_audit_events` row in the same transaction as the change.

## Acceptance tests

`tests/acceptance/p01-acceptance.mjs` exercises A01, A02 and the API part of R01 against a running app and its database, using two bootstrapped teams (`owner.a@example.test`, `owner.b@example.test`, both with `FIELDVISIT_BOOTSTRAP_PASSWORD`).

```sh
cd tests/acceptance
npm ci
PGPASSWORD=… FIELDVISIT_BOOTSTRAP_PASSWORD=… npm test      # writes p01-evidence.json
```

The run ends with a sign-in burst to prove throttling, so wait one minute before running it again. Invitation tokens, links and passwords are never written to the evidence file.

## Phase boundary

| Included in P01 | Later |
|---|---|
| Teams, accounts, activations, access audit, places (PostgreSQL, EF Core migrations) | Visits and My Visits (P02) |
| Sign-in, sign-out, request verification, throttling, deactivation of existing sessions | Owner reports, CSV, Today refresh, HTTPS pilot (P03) |
| Owner setup screen, activation screen, executive place lookup | Android packaging (P04) |

The Phase 0 health and status contracts, dev proxy, production static serving and offline shell are unchanged. Unknown `/api` routes still return 404. Other unknown paths load the PWA so its screens survive a reload.