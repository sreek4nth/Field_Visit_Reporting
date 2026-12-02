# P3.2-RN Release Record — Hosted UAT

| Item | Value |
|---|---|
| Release | P3.2-RN UAT |
| Revision | `410e279` on `p32-render-neon-uat` (base P03 `b0ba49d`); deployed 2 Dec 2026. Previous deploy `4608ffd` (1 Dec) |
| App URL | https://field-visit-uat.onrender.com |
| Hosting | Render Free (Docker, Singapore), service `field-visit-uat`, in the developer's own account |
| Database | Neon Free, project `field-visit-uat` (AWS Singapore), branch `production`, database `neondb` |
| Migration head | `P32RN_DataProtectionKeys` |
| UAT team | "Field Visit Pilot (UAT)", Asia/Kolkata, owner `pilot.owner@example.test` |
| Approvals | Render + Neon change brief from Sir; WhatsApp approval 30 Nov 2026 to use the developer's own accounts |
| Cost | ₹0 — no card on either account |

## Validation results
| Check | Result | Date |
|---|---|---|
| Local regression on the branch (fresh DB) | P01 60/60, P02 46/46, P03 40/40 | 30 Nov 2026 |
| Hosted regression (RN-R) against Render + Neon | P01 60/60, P02 46/46, P03 40/40 | 30 Nov – 1 Dec 2026 |
| `/health`, `/api/v1/status` | Healthy, ready | 30 Nov – 1 Dec 2026 |
| Key ring stored and encrypted | 1 row, `encrypted = t` | 30 Nov – 1 Dec 2026 |
| Session survives redeploy | Still signed in after redeploying `4608ffd` | 30 Nov – 1 Dec 2026 |
| Forwarded entries measured | 3 normal, 4 with forged header → setting 3 | 30 Nov – 1 Dec 2026 |
| Forged-header burst | 403×20 then 429×5 | 30 Nov – 1 Dec 2026 |
| Startup log | Clean after `4608ffd` | 30 Nov – 1 Dec 2026 |

## Real Android phone UAT (A09) — 1 Dec 2026
Android phone, Chrome, app installed to the home screen and opened from the icon.

| Check | Result |
|---|---|
| Owner adds places and an executive; activation link sent privately | Pass |
| Activation on phone, sign-in, install, launch from icon | Pass |
| Visit with location allowed | Pass — "Location captured", ±24 m |
| Slow GPS | Pass — "Getting your location took too long", Retry / Save without location offered |
| Location blocked | Pass — "Location permission is blocked…", saved as Location unavailable |
| Interrupted save (airplane mode) → Retry save | Pass — one visit, no duplicate |
| Reopen / reload | Pass — still signed in, visits shown |
| Executive opens an owner page | Pass — blocked |
| Owner Today: 3 visits, statuses, visit detail with coordinates | Pass |
| Place-type filter + Download CSV | Pass — 1 visit |
| Deactivate executive | Pass — phone session ended |

Note: the executive in this run was the tester's own account (consented), not fictional; it was deactivated at the end.
Screenshots showing real coordinates are kept privately; published copies are blurred.

## Post-UAT change: Google Maps link (GML) — 2 Dec 2026
Owner Visit Detail shows "View on Google Maps" for captured locations (frontend only, no API key). Brief: Google Maps
Location Enhancement. Owner approval on WhatsApp, 2 Dec 2026 ("Good.. pls update"). Commit `410e279`, deployed to Render
the same day. Local: GML-01–04, 06, 08 pass (helper 15/15; P01 60/60, P02 46/46, P03 40/40). Hosted: link and unavailable
path checked on PC; installed Android app opens Google Maps and returns to the visit (GML-05); anonymous report API 401
(GML-07). Details in `P32RN_GML_NOTES.md`. Rollback: Render → Rollback to the `4608ffd` deploy.

## Evidence
`F:\P32RN_evidence\hosted\` and `F:\P32RN_evidence\phone\` on the developer's PC; zipped into the release assets.

## Open
- Tester handoff: tester names, test window and feedback channel to be confirmed by Sir.
