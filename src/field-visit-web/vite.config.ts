import { execSync } from 'node:child_process';
import react from '@vitejs/plugin-react';
import { defineConfig, loadEnv, type Plugin } from 'vite';
import { VitePWA } from 'vite-plugin-pwa';

/** Release stamp: the Git commit the build was made from ("-modified" if the working tree had uncommitted changes). */
function gitRevision(): string {
  try {
    const revision = execSync('git rev-parse --short HEAD', { encoding: 'utf8' }).trim();
    const modified = execSync('git status --porcelain', { encoding: 'utf8' }).trim() !== '';
    return modified ? `${revision}-modified` : revision;
  } catch {
    return 'unknown';
  }
}

/** Publishes /version.json (not precached) so the hosted release can be checked without signing in. */
function releaseInfo(info: Record<string, string>): Plugin {
  return {
    name: 'field-visit-release-info',
    generateBundle() {
      this.emitFile({ type: 'asset', fileName: 'version.json', source: `${JSON.stringify(info, null, 2)}\n` });
    },
  };
}

export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, process.cwd(), 'VITE_');
  const release = {
    revision: gitRevision(),
    builtAtUtc: new Date().toISOString(),
    mode,
    firebaseProject: env.VITE_FIREBASE_PROJECT_ID ?? '',
  };
  return {
    define: {
      __APP_REVISION__: JSON.stringify(release.revision),
      __APP_BUILT_AT__: JSON.stringify(release.builtAtUtc),
    },
    plugins: [
      react(),
      releaseInfo(release),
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
          navigateFallbackDenylist: [/^\/api(?:\/|\?|$)/, /^\/health(?:\/|\?|$)/, /^\/__\//, /^\/version\.json$/],
          cleanupOutdatedCaches: true,
        },
      }),
    ],
    server: {
      host: '127.0.0.1',
      port: 5173,
      strictPort: true,
      // Development: the Firebase Hosting emulator forwards /api and /health to the Functions emulator.
      proxy: {
        '/api': 'http://127.0.0.1:5000',
        '/health': 'http://127.0.0.1:5000',
      },
    },
  };
});