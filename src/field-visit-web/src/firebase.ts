// Firebase web configuration. The build mode selects exactly one Firebase environment (.env.<mode>):
//   npm run build:emulator  → Emulator Suite (project demo-field-visit)
//   npm run build           → production values from .env.production.local (kept outside the repository)
// API requests always go to the same origin (/api/v1 via Firebase Hosting rewrites), never to another project.
import { initializeApp } from 'firebase/app';
import { browserLocalPersistence, connectAuthEmulator, getAuth, setPersistence } from 'firebase/auth';

const config = {
  apiKey: import.meta.env.VITE_FIREBASE_API_KEY,
  authDomain: import.meta.env.VITE_FIREBASE_AUTH_DOMAIN,
  projectId: import.meta.env.VITE_FIREBASE_PROJECT_ID,
  appId: import.meta.env.VITE_FIREBASE_APP_ID,
};

if (!config.apiKey || !config.projectId) {
  throw new Error('Firebase configuration is missing. Build with --mode emulator, or provide .env.production.local.');
}

export const firebaseApp = initializeApp(config);
export const auth = getAuth(firebaseApp);
void setPersistence(auth, browserLocalPersistence);

const emulatorUrl = import.meta.env.VITE_FIREBASE_AUTH_EMULATOR_URL;
if (emulatorUrl) connectAuthEmulator(auth, emulatorUrl, { disableWarnings: true });

export const firebaseEnvironment = { projectId: config.projectId, emulator: Boolean(emulatorUrl) };