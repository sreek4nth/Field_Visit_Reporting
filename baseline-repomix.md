This file is a merged representation of a subset of the codebase, containing files not matching ignore patterns, combined into a single document by Repomix.

# File Summary

## Purpose
This file contains a packed representation of a subset of the repository's contents that is considered the most important context.
It is designed to be easily consumable by AI systems for analysis, code review,
or other automated processes.

## File Format
The content is organized as follows:
1. This summary section
2. Repository information
3. Directory structure
4. Repository files (if enabled)
5. Multiple file entries, each consisting of:
  a. A header with the file path (## File: path/to/file)
  b. The full contents of the file in a code block

## Usage Guidelines
- This file should be treated as read-only. Any changes should be made to the
  original repository files, not this packed version.
- When processing this file, use the file path to distinguish
  between different files in the repository.
- Be aware that this file may contain sensitive information. Handle it with
  the same level of security as you would the original repository.

## Notes
- Some files may have been excluded based on .gitignore rules and Repomix's configuration
- Binary files are not included in this packed representation. Please refer to the Repository Structure section for a complete list of file paths, including binary files
- Files matching these patterns are excluded: **/bin/**, **/obj/**, **/node_modules/**, **/dist/**, .artifacts/**, **/package-lock.json
- Files matching patterns in .gitignore are excluded
- Files matching default ignore patterns are excluded

# Directory Structure
````
src/
  field-visit-web/
    public/
      icons/
        app-192.png
        app-512.png
        maskable-512.png
    src/
      main.tsx
      styles.css
    index.html
    package.json
    tsconfig.json
    vite.config.ts
  FieldVisit.Api/
    FieldVisit.Api.csproj
    Program.cs
.gitignore
FieldVisit.slnx
global.json
README.md
VALIDATION.md
````

# Files

## File: src/field-visit-web/src/main.tsx
````typescript
import { StrictMode, useEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';
import './styles.css';

type Connection = 'checking' | 'connected' | 'unavailable';

const connectionMessages: Record<Connection, string> = {
  checking: 'Checking connection…',
  connected: 'Connected to the server',
  unavailable: 'The server is unavailable. Check your connection and try again.',
};

async function checkConnection(signal: AbortSignal) {
  const response = await fetch('/api/v1/status', { cache: 'no-store', signal });
  if (!response.ok) {
    throw new Error('Status request failed');
  }

  const result = await response.json();
  if (result?.service !== 'field-visit' || result?.status !== 'ready') {
    throw new Error('Unexpected status response');
  }
}

function App() {
  const [connection, setConnection] = useState<Connection>('checking');
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    const controller = new AbortController();
    const timeout = AbortSignal.timeout(5000);
    const signal = AbortSignal.any([controller.signal, timeout]);

    checkConnection(signal)
      .then(() => {
        if (!controller.signal.aborted) setConnection('connected');
      })
      .catch(() => {
        if (!controller.signal.aborted) setConnection('unavailable');
      });

    return () => controller.abort();
  }, [attempt]);

  function retry() {
    setConnection('checking');
    setAttempt((previous) => previous + 1);
  }

  return (
    <main className="shell">
      <img src="/icons/app-192.png" className="app-icon" width="56" height="56" alt="" />
      <h1>Field Visit Reporting</h1>
      <section className="connection" aria-labelledby="connection-title">
        <h2 id="connection-title">Server connection</h2>
        <p role="status" data-state={connection}>{connectionMessages[connection]}</p>
        {connection === 'unavailable' && (
          <button type="button" onClick={retry}>Try again</button>
        )}
      </section>
    </main>
  );
}

const root = document.getElementById('root');
if (!root) throw new Error('Missing app root');
createRoot(root).render(<StrictMode><App /></StrictMode>);
````

## File: src/field-visit-web/src/styles.css
````css
:root {
  font-family: system-ui, sans-serif;
  color: #172c25;
  background: #f4f6f2;
  line-height: 1.5;
}

body {
  margin: 0;
}

.shell {
  box-sizing: border-box;
  margin: 0 auto;
  max-width: 38rem;
  padding: clamp(1.25rem, 6vw, 4rem);
}

.app-icon {
  display: block;
}

h1 {
  font-size: clamp(1.75rem, 7vw, 2.5rem);
  line-height: 1.15;
  margin: 1rem 0 1.5rem;
}

.connection {
  min-height: 6rem;
  padding: 1rem 1.25rem;
  background: white;
  border: 1px solid #d7e0d9;
  border-radius: 1rem;
}

h2 {
  font-size: 1rem;
  margin: 0 0 .5rem;
}

p {
  margin: 0;
  color: #385449;
}

[data-state="unavailable"] {
  color: #803d28;
}

button {
  min-height: 44px;
  margin-top: .75rem;
  padding: .5rem 1rem;
  border: 0;
  border-radius: .5rem;
  background: #15594a;
  color: white;
  font: inherit;
  cursor: pointer;
}

button:focus-visible {
  outline: 3px solid #172c25;
  outline-offset: 3px;
}
````

## File: src/field-visit-web/index.html
````html
<!doctype html>
<html lang="en">
  <head>
    <meta charset="UTF-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <meta name="theme-color" content="#15594a" />
    <link rel="icon" href="/icons/app-192.png" type="image/png" />
    <title>Field Visit Reporting</title>
  </head>
  <body>
    <div id="root"></div>
    <script type="module" src="/src/main.tsx"></script>
  </body>
</html>
````

## File: src/field-visit-web/package.json
````json
{
  "name": "field-visit-web",
  "version": "0.1.0",
  "private": true,
  "type": "module",
  "engines": {
    "node": ">=22.12.0"
  },
  "scripts": {
    "dev": "vite",
    "build": "tsc --noEmit && vite build"
  },
  "dependencies": {
    "react": "19.2.6",
    "react-dom": "19.2.6"
  },
  "devDependencies": {
    "@types/react": "19.2.14",
    "@types/react-dom": "19.2.3",
    "@vitejs/plugin-react": "5.2.0",
    "typescript": "5.9.3",
    "vite": "7.3.8",
    "vite-plugin-pwa": "1.1.0"
  },
  "overrides": {
    "workbox-build": "7.3.0",
    "workbox-window": "7.3.0",
    "serialize-javascript": "7.1.4"
  }
}
````

## File: src/field-visit-web/tsconfig.json
````json
{
  "compilerOptions": {
    "target": "ES2022",
    "lib": ["ES2022", "DOM", "DOM.Iterable"],
    "module": "ESNext",
    "moduleResolution": "Bundler",
    "jsx": "react-jsx",
    "strict": true,
    "noUnusedLocals": true,
    "noUnusedParameters": true,
    "noEmit": true,
    "skipLibCheck": true
  },
  "include": ["src"]
}
````

## File: src/field-visit-web/vite.config.ts
````typescript
import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';
import { VitePWA } from 'vite-plugin-pwa';

export default defineConfig({
  plugins: [
    react(),
    VitePWA({
      registerType: 'autoUpdate',
      manifest: {
        id: '/',
        name: 'Field Visit Reporting',
        short_name: 'Field Visits',
        description: 'Field visit reporting for executives and owners.',
        start_url: '/',
        scope: '/',
        display: 'standalone',
        background_color: '#f4f6f2',
        theme_color: '#15594a',
        icons: [
          { src: '/icons/app-192.png', sizes: '192x192', type: 'image/png', purpose: 'any' },
          { src: '/icons/app-512.png', sizes: '512x512', type: 'image/png', purpose: 'any' },
          { src: '/icons/maskable-512.png', sizes: '512x512', type: 'image/png', purpose: 'maskable' },
        ],
      },
      workbox: {
        globPatterns: ['**/*.{html,js,css,png}'],
        navigateFallbackDenylist: [/^\/api(?:\/|\?|$)/, /^\/health(?:\/|\?|$)/],
        cleanupOutdatedCaches: true,
      },
    }),
  ],
  server: {
    host: '127.0.0.1',
    port: 5173,
    strictPort: true,
    proxy: {
      '/api': 'http://127.0.0.1:5080',
    },
  },
});
````

## File: src/FieldVisit.Api/FieldVisit.Api.csproj
````
<Project Sdk="Microsoft.NET.Sdk.Web">
  <PropertyGroup>
    <TargetFramework>net10.0</TargetFramework>
    <Nullable>enable</Nullable>
    <ImplicitUsings>enable</ImplicitUsings>
    <TreatWarningsAsErrors>true</TreatWarningsAsErrors>
  </PropertyGroup>
</Project>
````

## File: src/FieldVisit.Api/Program.cs
````csharp
var builder = WebApplication.CreateBuilder(args);
builder.Services.AddHealthChecks();
builder.Services.AddProblemDetails();

var app = builder.Build();
app.UseExceptionHandler();

if (Directory.Exists(app.Environment.WebRootPath))
{
    app.UseDefaultFiles();
    app.UseStaticFiles();
}

app.MapHealthChecks("/health");
app.MapGet("/api/v1/status", (HttpContext context) =>
{
    context.Response.Headers.CacheControl = "no-store";
    return new ServiceStatus("field-visit", "ready");
});

app.Run();

internal sealed record ServiceStatus(string Service, string Status);
````

## File: .gitignore
````
**/bin/
**/obj/
**/node_modules/
**/dist/
.artifacts/
.env
.env.*
*.user
.DS_Store
````

## File: FieldVisit.slnx
````
<Solution>
  <Folder Name="/src/">
    <Project Path="src/FieldVisit.Api/FieldVisit.Api.csproj" />
  </Folder>
</Solution>
````

## File: global.json
````json
{
  "sdk": {
    "version": "10.0.100",
    "rollForward": "latestFeature",
    "allowPrerelease": false
  }
}
````

## File: README.md
````markdown
# Field Visit Reporting — Phase 0 baseline

Phase 0 establishes the application foundation for a small field visit product. The built web shell checks the ASP.NET Core API and can be installed as a PWA by a supported browser. The next implementation phase starts from this source and the approved Work Chat kickoff.

## Run locally

Use the .NET 10 SDK and Node.js 22.12 or later. From this directory, run the API in one terminal.

```sh
dotnet build FieldVisit.slnx -c Release
dotnet run --project src/FieldVisit.Api --no-launch-profile -- --urls http://127.0.0.1:5080
```

In another terminal, run the web dev server.

```sh
cd src/field-visit-web
npm ci
npm run dev
```

Open http://127.0.0.1:5173. The web dev server proxies API calls to port 5080. The service worker is included in the production web build.

| API | Expected local response |
|---|---|
| `GET /health` | HTTP 200, `Healthy`. Checks the running process. |
| `GET /api/v1/status` | HTTP 200, `{"service":"field-visit","status":"ready"}`, with `Cache-Control: no-store`. This is the web shell's API connection check. |

## Build and run the production bundle locally

Run these commands from the repository root on Bash. On Windows PowerShell, use `New-Item -ItemType Directory -Force .artifacts/app/wwwroot` and `Copy-Item -Path src/field-visit-web/dist/* -Destination .artifacts/app/wwwroot -Recurse -Force` for the directory and copy operations.

```sh
npm --prefix src/field-visit-web ci
npm --prefix src/field-visit-web run build
dotnet publish src/FieldVisit.Api/FieldVisit.Api.csproj -c Release -o .artifacts/app
mkdir -p .artifacts/app/wwwroot
cp -R src/field-visit-web/dist/. .artifacts/app/wwwroot/
cd .artifacts/app
dotnet FieldVisit.Api.dll --urls http://127.0.0.1:5090
```

Open http://127.0.0.1:5090 in Chromium or Chrome. Use the browser's install option to check the PWA. The app shell is cached after the first successful load. The status endpoint uses the network, so a cached shell shows an unavailable state when disconnected. On reconnection, **Try again** checks the API. Use HTTPS for a hosted environment or a phone pilot.

## FMCG references and phase boundary

| FMCG snapshot evidence | Phase 0 decision |
|---|---|
| The backend uses ASP.NET Core with a dedicated API project. | Use a small ASP.NET Core API on .NET 10 with versioned HTTP endpoints. |
| The frontend uses React, Vite and a PWA plugin. | Use React and TypeScript with Vite. Precache static files and keep API traffic on the network. |
| The existing customer visit is scoped to route execution and can link to an order. | Implement a standalone visit in the first feature phase. |
| The frontend contains a Capacitor Android project, including a remote HTTP shell configuration. | Validate the web PWA first. Evaluate a bundled Android build using the same HTTPS API after the PWA pilot. |

Phase 0 establishes build, serve, installability and API connectivity. Accounts, database migrations, visit capture, GPS, owner reporting, deployment and Android packaging belong to subsequent implementation. See `VALIDATION.md` for checked outcomes and `baseline-repomix.md` for the source handoff.
````

## File: VALIDATION.md
````markdown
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
````
