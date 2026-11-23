# Phase 0 validation

**Status:** Validated locally on 20 November 2026. Target-device testing remains part of the PWA field pilot.

| Acceptance check | Result | Direct evidence |
|---|---|---|
| Build and publish the .NET API | Passed | .NET SDK 10.0.404. Release build had 0 warnings and 0 errors. Published output started on loopback and served the built web assets. |
| Restore and build the frontend | Passed | Node.js 24.22.3. Clean `npm ci` succeeded. TypeScript and Vite production build passed. The build emitted a manifest, service worker and static asset precache. |
| Run the split dev setup | Passed | The Vite shell loaded and `GET /api/v1/status` reached the API through the dev proxy. |
| Check the API contract | Passed | `/health` returned 200 and `Healthy`. `/api/v1/status` returned 200, the expected JSON and `Cache-Control: no-store`. An unknown API route returned 404. |
| Check the PWA shell and installability | Passed | Headless Chromium 153 at a 390 px mobile viewport had no horizontal overflow. The service worker controlled the page. All declared PNG icon dimensions matched. Chromium reported zero installability errors. |
| Check connection loss and recovery | Passed | With Chromium offline, reloading loaded the cached shell and displayed the unavailable state. The status response was absent from the service worker cache. After restoring connectivity, **Try again** reconnected without an uncaught page error. |
| Check locked web dependencies | Passed | The registry audit reported zero known vulnerabilities at validation time. npm emitted deprecation warnings for several transitive build dependencies. |

Browser validation used a local loopback origin and mobile viewport emulation. A physical Android install, a hosted HTTPS deployment and production workflows remain unverified. The first feature phase depends on this source baseline and the approved Work Chat kickoff. The ZIP includes the full lockfile and PNG icons alongside the Repomix source snapshot.
