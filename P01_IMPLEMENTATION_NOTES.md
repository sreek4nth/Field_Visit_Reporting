# P01 implementation notes

Starting point: Phase 0 archive v0.1.0 (SHA-256 `8ba99fe7…4980ba`, tree `18a58e02…`), its `baseline-repomix.md` and P00 closure evidence (F00-01 accepted, O00-01 noted). The P00 Repomix matched the source exactly before any edit.

## Changed areas

| Area | Files |
|---|---|
| Persistence | `Data/Entities.cs`, `Data/AppDbContext.cs`, `Data/DesignTimeDbContextFactory.cs`, `Data/Migrations/20261121063235_P01_AccessAndPlaces*` and `AppDbContextModelSnapshot.cs` (generated with `dotnet ef` 10.0.14) |
| Access rules | `Access/AccountService.cs` (provision, reissue, redeem, deactivate, bootstrap), `Access/CurrentAccount.cs` (per-request active-account check), `Access/ActivationTokens.cs`, `Access/AccessOptions.cs` |
| HTTP | `Endpoints/SessionEndpoints.cs`, `Endpoints/AdminEndpoints.cs`, `Common/Problems.cs`, `Common/Values.cs`, `Program.cs` |
| Operator | `Cli/OperatorCommands.cs` (`migrate`, `bootstrap-owner`), `.config/dotnet-tools.json` |
| Web | `src/api.ts`, `src/main.tsx`, `src/SignInPage.tsx`, `src/ActivatePage.tsx`, `src/OwnerSetup.tsx`, `src/ExecutiveHome.tsx`, `src/styles.css`, `vite.config.ts` (`/health` proxy, F00-01) |
| Proof | `tests/acceptance/p01-acceptance.mjs` |

## Schema

| Table | Key columns and constraints |
|---|---|
| `teams` | `Id`, `Name`, `TimeZone` (IANA) |
| `accounts` (Identity user) | `Id`, `TeamId` → teams, `DisplayName`, `Role` ∈ {owner, executive}, `Status` ∈ {pending_activation, active, inactive}, unique `NormalizedEmail` and `NormalizedUserName`, alternate key (`TeamId`, `Id`) |
| `activations` | `Id`, (`TeamId`, `AccountId`) → accounts(`TeamId`, `Id`), unique `TokenDigest` (SHA-256 hex), `ExpiresAtUtc`, `ConsumedAtUtc`, `InvalidatedAtUtc` |
| `access_audit_events` | `Id`, (`TeamId`, `ActorAccountId`) and (`TeamId`, `TargetAccountId`) → accounts(`TeamId`, `Id`), `Action` ∈ {owner_provisioned, executive_provisioned, invitation_reissued, account_activated, executive_deactivated}, `OccurredAtUtc` |
| `places` | `Id`, `TeamId` → teams, `Name` (1–120, not blank), `Type` ∈ {office, doctor_clinic, medical_store}, `IsActive`, alternate key (`TeamId`, `Id`) ready for the P02 visit relationship |

Composite foreign keys make the database reject an activation or audit row that points at another team's account. All deletes are restricted, so history is kept.

## Guarantees and how they are enforced

| Guarantee | Mechanism |
|---|---|
| Server-derived identity | `RequireAccount()` reloads the account on every protected request. Role, team and active status come from the row, never from the request. |
| Stale session after deactivation | Deactivation sets `Status=inactive` and rotates the security stamp. The next request fails the per-request check, which signs the cookie out and returns 401 `session_ended`. |
| Same-team operations | Owner operations take the team from the session. Record IDs from other teams return 404 (not 403), so their existence is not revealed. |
| One-time redemption | The account row is locked (`FOR UPDATE`), then a conditional `UPDATE … WHERE consumed IS NULL AND invalidated IS NULL AND expires > now` consumes the invitation. Only one concurrent request can affect the row. |
| Reissue invalidates old links | Under the same account lock, all open invitations are invalidated before the new one is inserted, in one transaction. |
| Audit with the change | Each accepted change adds its audit row to the same `SaveChanges` and transaction. A rejected request rolls back or never writes. A repeated deactivation returns 204 without a write. |
| Lock order | Reissue, redeem and deactivate all lock the account row first, so they cannot deadlock each other. |
| Request verification | ASP.NET Core antiforgery: `GET /session/csrf` returns the token, and middleware validates `X-CSRF-TOKEN` on every `/api` mutation, including sign-in and redemption. Cookies are HttpOnly and SameSite=Strict, and Secure on HTTPS. |
| Credential safety | Generic `invalid_credentials` for unknown, wrong, pending and inactive accounts, with a dummy hash check to even out timing. Throttling per client IP per endpoint. Identity lockout after 10 failures for 15 minutes. Tokens appear only in the link fragment and are stored only as digests. Logs record IDs and actions only. |
| No protected data in caches | `/api` responses send `no-store`. The service worker precaches static files only (Phase 0 config unchanged). Session state lives in memory in the PWA. |

## Pilot defaults chosen in P01 (please confirm)

| Setting | Default | Source |
|---|---|---|
| Invitation lifetime | 24 hours | Set 02 05 |
| Password policy | 10–128 characters, no composition rules | Chosen for the pilot. Identity hashing (PBKDF2). |
| Session | Persistent cookie, 12-hour sliding | Chosen so an installed PWA survives an app restart within a working day. |
| Throttling | 20 attempts per minute per IP, separately for sign-in and activation; lockout after 10 failures for 15 minutes | Chosen for the pilot |
| Landing screens | Owner → Team setup (Today arrives in P03). Executive → Record Visit with the place lookup (saving arrives in P02). | Phase boundary |
| Unknown non-API paths | Serve `index.html` (fixes O00-01). Unknown `/api` paths still return 404. | P00 observation |

## Out of scope (unchanged)

Visits, location capture, My Visits, reports, CSV, hosted HTTPS pilot, Android. Owner-account administration and public registration are outside the pilot.

## Validation record (21 November 2026, reviewer's Windows PC)

Environment: Windows 10 (19045), .NET SDK 10.0.401, Node.js v24.21.0, local PostgreSQL on port 5432, Google Chrome.

| Case | Result | Evidence |
|---|---|---|
| R01 build | Pass | `dotnet build FieldVisit.slnx -c Release` succeeded with real EF Core 10.0.14, Identity 10.0.14 and Npgsql 10.0.3. `npm ci` found 0 vulnerabilities. Web build passed (`tsc` and Vite, 11 precache entries). `dotnet publish` succeeded. |
| R01 clean database and upgrade | Pass | The first `migrate` created `fieldvisit_p01` and applied `20261121063235_P01_AccessAndPlaces`. The second `migrate` reported "Database is up to date". The idempotent script `p01-migration.sql` was generated for review. P00 had no schema, so P00 to P01 is this migration on an empty database. |
| R01 P00 regression | Pass | `/health` returned 200 `Healthy`. `/api/v1/status` returned the contract with `no-store`. Unknown API routes returned 404. The shell and `/setup` were served from the production host. |
| A01 | Pass | Acceptance script `tests/acceptance/p01-acceptance.mjs`, all 60 checks passed. Covers provision, reissue (old link rejected), expiry, too-short password keeping the link usable, three concurrent redemptions with exactly one success, a single audit row per accepted change, and only the token digest stored. |
| A02 | Pass | Same run. Executive got 403 on every owner operation. Owner B got 404 on team A IDs, with state and audit unchanged. Place lookup was team-scoped and literal. Deactivation ended an open session (401 `session_ended`). Repeated deactivation added no audit. Missing or foreign request tokens got 403. Throttling returned 429 (18 of 30 attempts). |
| Manual browser check | Pass | Chrome: owner added an executive and copied the one-time link. Activation in an Incognito window succeeded. The executive landed on Record Visit and the search showed only team A places. After the owner deactivated the executive, the open session returned to Sign in. |

Corrections during validation: one fix to the test client only. It now sends the request-verification cookie that it fetched for the first mutation. Application code was not changed after the first build.

Remaining limitations: local HTTP only, with no hosted HTTPS environment (P03). `Properties/launchSettings.json` was added by Visual Studio and is not used by the documented commands.