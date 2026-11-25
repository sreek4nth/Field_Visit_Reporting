// Cloud Functions entry point. One HTTPS function serves the whole /api/v1 contract (Firebase Hosting rewrites
// /api/** and /health to it). Region asia-south1 (Mumbai) for the Asia/Kolkata pilot team.
import { setGlobalOptions } from 'firebase-functions/v2';
import { onRequest } from 'firebase-functions/v2/https';
import { createApp } from './app.js';

setGlobalOptions({ region: 'asia-south1', maxInstances: 10 });

export const api = onRequest({ invoker: 'public', concurrency: 40, memory: '512MiB', timeoutSeconds: 60 }, createApp());