// Development only: runs the same Express app without the Functions emulator, against the Auth and Firestore
// emulators named by FIREBASE_AUTH_EMULATOR_HOST and FIRESTORE_EMULATOR_HOST.
import { createApp } from './app.js';

const port = Number(process.env.PORT ?? 5081);
createApp().listen(port, '127.0.0.1', () => console.log(`Field Visit API (local) on http://127.0.0.1:${port}`));