# P3.2-RN Implementation Notes — Render + Neon hosting changes

Base: accepted P03 (`b0ba49d`). Branch: `p32-render-neon-uat`. No product behaviour change; hosting and security only.

## Commits
| Commit | Change |
|---|---|
| `ee67ff9` | Dockerfile, encrypted persistent key ring with reviewed migration, Secure cookies on an HTTPS origin, trusted client address for rate limiting |
| `7186ee9` | P03 acceptance R03 reads the P02 run day from the data |
| `6add53d` | Requests are treated as HTTPS behind Render's TLS proxy when the public origin is HTTPS |
| `4608ffd` | Runtime image installs `libgssapi-krb5-2` (clean startup log) |

## Work packages
**Secure cookies.** When `Access:PublicOrigin` is `https`, the session and antiforgery cookies use `SecurePolicy=Always`.

**HTTPS behind the proxy.** Render terminates TLS and forwards plain HTTP. With an `https` origin, a small middleware sets
`Request.Scheme = "https"` before the rest of the pipeline. Without it the antiforgery service returned 500
("SecurePolicy=Always but request not SSL").

**Encrypted persistent key ring.** `PersistKeysToDbContext<AppDbContext>` stores keys in `data_protection_keys`.
`ProtectKeysWithCertificate` encrypts them with a PFX loaded from `DataProtection__CertificateBase64` /
`DataProtection__CertificatePassword` (`X509CertificateLoader.LoadPkcs12`, ephemeral key set; refuses a certificate without
a private key). On an `https` origin the server refuses to start without the certificate. Operator commands (`migrate`,
`bootstrap-owner`) do not need it. Result: sign-in survives redeploys; the stored key XML shows `encrypted = t`.

**Reviewed migration.** `20261130081607_P32RN_DataProtectionKeys` creates only `data_protection_keys`
(Id identity, FriendlyName, Xml). Down drops it. Generated with dotnet-ef and reviewed before applying.

**Proxy-safe rate limiting.** `ClientAddress.Resolve` takes the N-th `X-Forwarded-For` entry from the right
(`Access:ForwardedTrustedEntries`), falling back to the socket address. A client-supplied header cannot change the
partition. The limiter logs `credential_attempt forwardedEntries=N` (count only, no addresses) for measurement.
Measured value on Render: 3.

**Small pool.** The connection string sets `Maximum Pool Size=5; Timeout=30` to stay inside Neon Free limits.

**Container.** Multi-stage: Node 22 builds the PWA, .NET SDK 10 publishes the API, ASP.NET 10 runtime serves both as a
non-root user on `$PORT` (default 10000). `.dockerignore` keeps tests, docs, evidence, `.env*` and certificates out of the image.

## Deviations from the accepted test suites
1. **Migration head check (P02, P03 acceptance).** The head may now be `P32RN_DataProtectionKeys` directly after
   `P02_Visits`. No other change to those checks.
2. **P03 R03 date.** Previously fixed at 23 Nov 2026 (the P02 run day on the original database). On a fresh database the
   P02 day is read from the earliest non-fixture visit, in Asia/Kolkata.

## Not changed
API contract, screens, roles, CSV format, visit rules, offline/retry behaviour. Firebase work on `main` (P3.1) is untouched.
The on-screen release/version stamp from `main` is not on this branch; the deployed build is identified by the Render deploy
commit (see the release record).
