# P3.1 Runbook — Firebase-first build

Commands are for Windows PowerShell from the project folder (`F:\field-visit-project`). Use `npm.cmd` / `npx.cmd`.

## 1. One-time setup (local)

| Need | Command / check |
|---|---|
| Node 22+ | `node -v` (Node 24 is fine; the Functions emulator uses the installed Node) |
| Java 21 (Firestore emulator) | `winget install EclipseAdoptium.Temurin.21.JDK`, then a **new** PowerShell window: `java -version` → 21 |
| Firebase CLI 15.37.0 | `npm.cmd install -g firebase-tools@15.37.0`, then `firebase.cmd --version` |
| Packages | `npm.cmd --prefix functions install` · `npm.cmd --prefix src\field-visit-web install` · `npm.cmd --prefix tools install` · `npm.cmd --prefix tests\firebase install` |

No Google account or cloud project is needed locally: the project ID `demo-field-visit` keeps everything inside the Emulator Suite.

## 2. Build and start the emulators
```powershell
npm.cmd --prefix functions run build
npm.cmd --prefix src\field-visit-web run build:emulator
$env:FUNCTIONS_DISCOVERY_TIMEOUT = '60'
firebase.cmd emulators:start --project demo-field-visit
```
`FUNCTIONS_DISCOVERY_TIMEOUT` (seconds) gives the first load of the function code more than the default 10 s; on Windows the
first load is slowed by antivirus scanning of `node_modules`. If `java` is not found in a VS Code terminal opened before Java was
installed, use a new PowerShell window or sign out and in again.
```
Ports: Hosting (the PWA and API) http://127.0.0.1:5000 · Emulator UI http://127.0.0.1:4000 · Auth 9099 · Firestore 8080 · Functions 5001.
Leave this window open. Data is in memory and is cleared when the emulators stop.

## 3. Migration rehearsal and parity (F031-05, F031-06)

Needs the accepted P03 database (`fieldvisit_p01`) and the P03 API running on http://127.0.0.1:5090 (from `.artifacts\app`), plus **fresh** emulators.

```powershell
cd tests\firebase
$env:PGPASSWORD = 'postgres'
$env:FIELDVISIT_BOOTSTRAP_PASSWORD = '<P03 owner password>'
npm.cmd run test:migration
```
This runs: import dry run → import → rerun (must be all "unchanged") → reconcile → controlled owner credential reset →
report, CSV, detail and list comparison with P03 on the same records. Reports: `f031-import-*.json`, `f031-reconcile.json`, `f031-migration-evidence.json`.

The same steps by hand: `node tools\fv-admin.mjs import --emulator --dry-run`, `... import --emulator`, `... reconcile --emulator`,
`... set-owner-password --emulator --email owner.a@example.test`.

## 4. Acceptance suite (F031-01 … F031-04, F031-06)

Run after step 3 (owners now have Firebase credentials). Wait one minute after the migration test.
```powershell
npm.cmd test
```
Evidence: `f031-acceptance-evidence.json`, `f031-sample.csv`. Then repeat the P01–P03 browser checks at http://127.0.0.1:5000.

## 5. Accounts after migration

- Password hashes are **not** migrated (Firebase Auth cannot verify ASP.NET Identity PBKDF2-HMAC-SHA512 hashes).
- Owners: `node tools\fv-admin.mjs set-owner-password --email <owner> (--emulator | --project <id>)` with the new password in `FIELDVISIT_BOOTSTRAP_PASSWORD`.
- Active executives: Setup shows "Needs a new sign-in link"; the owner clicks **New activation link**, the executive sets a password. Account ID, history and status stay the same (audit `account_reactivated`).
- Pending executives: invitations from P03 are closed at import (their links point at the old host); the owner sends a new link.
- Inactive executives: stay inactive, keep their history, get no credential.

## 6. UAT data options (for P3.2)

| Option | How | Use when |
|---|---|---|
| A. Fresh synthetic team (recommended for user testing) | `fv-admin bootstrap-owner --project <id> …` per team; owners add places and executives in the PWA | Testers start clean; no P03 records |
| B. Imported P03 synthetic data | `fv-admin import --project <id> --dry-run`, then `import`, `reconcile`, `set-owner-password` | Testers should see P03 history and reports |

Only fictional names, emails and places are used until the product owner approves real data.

## 7. P3.2 deployment order (exact)

1. **Project**: create the Firebase project (Blaze plan). Firestore in **Native mode**, location `asia-south1`. Authentication → Sign-in method → **Email/Password** on; enable email enumeration protection; password policy minimum length 10.
2. **Local link**: `firebase.cmd login`, then `firebase.cmd use --add` → choose the project, alias `pilot`.
3. **Function settings**: copy `functions\.env.example` to `functions\.env.<project-id>`; set `PUBLIC_ORIGIN=https://<project-id>.web.app` (or the custom domain).
4. **Web settings**: copy `src\field-visit-web\.env.production.example` to `.env.production.local`; fill from Project settings → Your apps → Web app. Leave the emulator URL empty.
5. **Rules and indexes first**: `firebase.cmd deploy --only firestore:rules,firestore:indexes --project pilot`. Wait until the four `visits` indexes show **Enabled** in the console.
6. **Functions**: `firebase.cmd deploy --only functions --project pilot` (builds `functions` first). If account operations fail with a permission error, grant the function's runtime service account the roles *Firebase Authentication Admin* and *Cloud Datastore User*.
   Then measure the forwarding chain: send one activation attempt **with** a made-up header
   (`curl.exe -X POST -H "Content-Type: application/json" -H "X-Forwarded-For: 192.0.2.1" -d "{\"token\":\"x\",\"password\":\"xxxxxxxxxx\"}" https://<project-id>.web.app/api/v1/activations/redeem`)
   and read the `activation_attempt` log line in Cloud Logging: `FORWARDED_TRUSTED_ENTRIES = forwardedEntries - 1`.
   Set it in `functions\.env.<project-id>`, redeploy functions, and repeat the forged-header throttling check against the hosted URL.
7. **PWA**: `npm.cmd --prefix src\field-visit-web run build`, then `firebase.cmd deploy --only hosting --project pilot`.
8. **Data**: `gcloud auth application-default login`, then option A or B from §6 with `--project <id>`.
9. **Smoke check**: `https://<project-id>.web.app/health` → `Healthy`; owner sign-in; add place and executive; activate on a phone; save a visit; owner report and CSV. Include a realistic concurrency check against the hosted pilot (several executives saving and retrying at the same time), since the local emulator cannot show this.
10. **Rollback**: `firebase.cmd hosting:rollback --project pilot` for the PWA; redeploy the previous tagged functions source for the API. Keep the P03 build available until P3.2 is accepted.

Credentials stay outside the repository: no service-account keys are needed (Application Default Credentials and `firebase login`).