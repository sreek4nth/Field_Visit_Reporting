/// <reference types="vite/client" />

interface ImportMetaEnv {
  readonly VITE_FIREBASE_API_KEY: string;
  readonly VITE_FIREBASE_AUTH_DOMAIN: string;
  readonly VITE_FIREBASE_PROJECT_ID: string;
  readonly VITE_FIREBASE_APP_ID: string;
  readonly VITE_FIREBASE_AUTH_EMULATOR_URL?: string;
}

/** Set at build time from Git (vite.config.ts). */
declare const __APP_REVISION__: string;
declare const __APP_BUILT_AT__: string;