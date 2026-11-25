import { getApps, initializeApp } from 'firebase-admin/app';
import { getAuth } from 'firebase-admin/auth';
import { getFirestore, type Firestore } from 'firebase-admin/firestore';

// One Firebase project per deployment. In the Emulator Suite the project is `demo-field-visit` and the
// FIRESTORE_EMULATOR_HOST / FIREBASE_AUTH_EMULATOR_HOST variables route every call to the emulators.
if (getApps().length === 0) initializeApp();

export const db: Firestore = getFirestore();
db.settings({ ignoreUndefinedProperties: true });

export const auth = getAuth();