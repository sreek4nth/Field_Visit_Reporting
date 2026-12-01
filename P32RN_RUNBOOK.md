# P3.2-RN Runbook — Render Free + Neon Free UAT

Hosted UAT of the accepted P03 app (`b0ba49d`) plus the P3.2-RN hardening, on branch `p32-render-neon-uat`.
No card, no Firebase. This branch is not merged into `main`.

| Item | Value |
|---|---|
| App URL | https://field-visit-uat.onrender.com |
| Render service | `field-visit-uat` — Free, Docker, Singapore, one container (API + built PWA) |
| Source | Public Git repo `sreek4nth/Field_Visit_Reporting`, branch `p32-render-neon-uat` |
| Health check path | `/health` |
| Database | Neon Free project `field-visit-uat`, AWS Singapore, branch `production`, database `neondb` |
| Secure workstation | Operator's PC — the only place migrations and bootstrap commands run |

Secrets (connection string, certificate, passwords) live only on the secure workstation and in Render environment
settings. They are never committed, pasted into chats or put in screenshots.

## 1. Render environment variables

| Key | Value |
|---|---|
| `ConnectionStrings__FieldVisit` | Neon **direct** (non-pooler) .NET connection string with `SSL Mode=VerifyFull; Channel Binding=Require; Maximum Pool Size=5; Timeout=30` |
| `DataProtection__CertificateBase64` | Base64 of the key-ring PFX (certificate with private key) |
| `DataProtection__CertificatePassword` | PFX password |
| `Access__PublicOrigin` | `https://field-visit-uat.onrender.com` |
| `Access__ForwardedTrustedEntries` | `3` (measured, see §5) |

With an `https` public origin the app refuses to start unless the key-ring certificate is configured.

## 2. Deploy a new revision
1. Push the commit to `p32-render-neon-uat` on the public repo.
2. Render → `field-visit-uat` → **Manual Deploy → Deploy latest commit**. Auto-deploy does not trigger for a public Git repo source.
3. Wait for **Live**. Check the deploy log shows the expected commit and no startup errors.
4. Check `GET /health` → `Healthy` and `GET /api/v1/status` → ready.
5. Sign in as an owner and open Reports. Sessions survive redeploys because the key ring is in the database.

## 3. Database migrations (from the secure workstation only)
The container never migrates on startup.
```powershell
cd F:\field-visit-project
dotnet publish src\FieldVisit.Api -c Release -o .artifacts\rn
cd .artifacts\rn
$env:ConnectionStrings__FieldVisit = (Get-Content "$HOME\Downloads\<neon connection file>" -Raw).Trim()
dotnet FieldVisit.Api.dll migrate
Remove-Item Env:ConnectionStrings__FieldVisit
```
Review every new migration before applying it. P3.2-RN adds one: `P32RN_DataProtectionKeys` (creates `data_protection_keys` only).

## 4. Create a team and its first owner
```powershell
$env:ConnectionStrings__FieldVisit = (Get-Content "<neon connection file>" -Raw).Trim()
$env:FIELDVISIT_BOOTSTRAP_PASSWORD = (Get-Content "<owner password file>" -Raw).Trim()
dotnet FieldVisit.Api.dll bootstrap-owner --team-name "Field Visit Pilot (UAT)" --time-zone Asia/Kolkata `
  --display-name "Pilot Owner" --email pilot.owner@example.test
Remove-Item Env:ConnectionStrings__FieldVisit, Env:FIELDVISIT_BOOTSTRAP_PASSWORD
```
Executives are added by the owner in Setup → Executives. Activation links are one-time and sent privately.

## 5. Forwarded-address measurement
Render's proxy chain appends entries to `X-Forwarded-For`. The rate limiter takes the N-th entry from the right.
1. Make one sign-in attempt normally and one with a forged `X-Forwarded-For: 203.0.113.9` header.
2. In the Render log, read `credential_attempt forwardedEntries=…`.
3. Measured on Render Singapore: **3** without the forged header, **4** with it. So `Access__ForwardedTrustedEntries=3`.
4. Check: a burst of 25 attempts with a forged header gave `403×20` then `429×5`. A forged header does not avoid the limit.

Repeat this measurement if Render changes its proxy chain (for example after a region or plan change).

## 6. Key ring certificate
- The Data Protection key ring is stored in `data_protection_keys`, encrypted with the certificate (`encrypted = t` in the XML).
- Losing or replacing the certificate without keeping the old one signs everyone out and invalidates open forms. To rotate:
  add the new certificate, keep the old one available for unprotecting, redeploy, then retire the old one after 90 days.
- The PFX and its password are kept only on the secure workstation.

## 7. Rollback
- **App:** Render → Events → pick the previous successful deploy → **Rollback**, or deploy an older commit.
- **Database:** the only P3.2-RN migration adds `data_protection_keys`. An older app revision ignores that table, so no
  database rollback is needed for an app rollback. To remove it on purpose (signs everyone out), run a reviewed script in
  the Neon SQL Editor: `DROP TABLE data_protection_keys;` and delete the `…_P32RN_DataProtectionKeys` row from
  `"__EFMigrationsHistory"`.
- **Data:** Neon console → Branches → `production` → Restore, within the Free plan's restore window. Take a Neon branch
  before any risky change.

## 8. Free-tier behaviour
- Render Free sleeps after 15 minutes without traffic. The first request after that takes up to about a minute.
- Neon Free suspends compute when idle and has a small storage limit. UAT data is fictional and small.
- Free tiers have no SLA. This environment is for UAT only, not production.

## 9. Shut down after UAT
1. Owner deactivates every UAT executive.
2. Render → Settings → Suspend (or delete) the service.
3. Neon: keep the project until the UAT report is accepted, then delete it.
4. Delete the local secret files on the secure workstation once the environment is deleted.
