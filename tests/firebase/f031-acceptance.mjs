// P3.1 acceptance run against the Firebase Emulator Suite (Hosting → Functions → Auth + Firestore).
// Covers F031-02 (account lifecycle), F031-03 (team isolation incl. direct Firestore access),
// F031-04 (visit save and retry) and F031-06 (reports on a fresh fixture: midnight, history, CSV).
// F031-05 and report parity with P03 are in f031-migration.mjs.
//
// Prerequisites: emulators running (firebase emulators:start), owners for two teams with credentials:
//   owner.a@example.test and owner.b@example.test, password in FIELDVISIT_BOOTSTRAP_PASSWORD
//   (created with tools/fv-admin.mjs bootstrap-owner, or imported and reset with set-owner-password).
//
// Evidence: f031-acceptance-evidence.json and f031-sample.csv. No tokens or passwords are recorded.

import { randomUUID } from 'node:crypto';
import { writeFileSync } from 'node:fs';

process.env.FIRESTORE_EMULATOR_HOST ??= '127.0.0.1:8080';
process.env.FIREBASE_AUTH_EMULATOR_HOST ??= '127.0.0.1:9099';
const PROJECT = 'demo-field-visit';
const BASE = (process.env.FV_BASE_URL ?? 'http://127.0.0.1:5000').replace(/\/$/, '');
const AUTH = `http://${process.env.FIREBASE_AUTH_EMULATOR_HOST}`;
const FIRESTORE = `http://${process.env.FIRESTORE_EMULATOR_HOST}`;
const OWNER_PASSWORD = process.env.FIELDVISIT_BOOTSTRAP_PASSWORD ?? '';
const OWNER_A = process.env.FV_OWNER_A_EMAIL ?? 'owner.a@example.test';
const OWNER_B = process.env.FV_OWNER_B_EMAIL ?? 'owner.b@example.test';
const RUN = Date.now().toString(36);
const EXEC_PASSWORD = `Pilot-${randomUUID()}`;
const CSV_HEADER = 'visit_id,visit_datetime,executive,place,place_type,outcome,note,location_status';

if (!OWNER_PASSWORD) {
  console.error('Set FIELDVISIT_BOOTSTRAP_PASSWORD to the owners\' password first.');
  process.exit(2);
}

const { initializeApp } = await import('firebase-admin/app');
const { getFirestore, Timestamp } = await import('firebase-admin/firestore');
const { getAuth } = await import('firebase-admin/auth');
initializeApp({ projectId: PROJECT });
const db = getFirestore();
const adminAuth = getAuth();

// ---------------------------------------------------------------- recording
const results = [];
const evidence = {};
let currentCase = '';
function check(name, pass, detail = '') {
  results.push({ case: currentCase, check: name, pass: !!pass, detail });
  console.log(`${pass ? 'PASS' : 'FAIL'} ${currentCase} ${name}${detail ? `  (${detail})` : ''}`);
}
function section(id, title) {
  currentCase = id;
  console.log(`\n=== ${id} ${title}`);
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const code = (r) => r.body?.code ?? '';
const tokenOf = (url) => new URL(url).hash.replace(/^#token=/, '');
const sum = (list) => list.reduce((a, x) => a + x.count, 0);
const auditCount = async (targetId, action) => (await db.collection('auditEvents').where('targetAccountId', '==', targetId).get()).docs.filter((d) => !action || d.get('action') === action).length;

// ---------------------------------------------------------------- clients
async function authSignIn(email, password) {
  const r = await fetch(`${AUTH}/identitytoolkit.googleapis.com/v1/accounts:signInWithPassword?key=demo-key`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ email, password, returnSecureToken: true }),
  });
  const body = await r.json();
  return { ok: r.ok, idToken: body.idToken ?? null, error: body.error?.message ?? null };
}

class Client {
  constructor(label) { this.label = label; this.token = null; }
  async signIn(email, password) {
    const s = await authSignIn(email, password);
    this.token = s.idToken;
    if (!s.ok) return { status: 401, error: s.error, session: null };
    const session = await this.req('GET', '/api/v1/session');
    return { status: session.status, error: null, session: session.body };
  }
  async req(method, path, body) {
    const headers = { Accept: 'application/json' };
    if (body !== undefined) headers['Content-Type'] = 'application/json';
    if (this.token) headers.Authorization = `Bearer ${this.token}`;
    const response = await fetch(BASE + path, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
    const text = Buffer.from(await response.arrayBuffer()).toString('utf8'); // keeps a UTF-8 BOM visible
    let json = null;
    try { json = text ? JSON.parse(text) : null; } catch { /* not JSON */ }
    return { status: response.status, body: json, text, headers: response.headers };
  }
}
const anon = () => new Client('anonymous');

async function provisionExecutive(owner, name, { activate = true, signIn = true } = {}) {
  const email = `${name.toLowerCase()}.${RUN}@example.test`;
  const created = await owner.req('POST', '/api/v1/admin/executives', { displayName: `${name} (fictional)`, email });
  if (created.status !== 201) throw new Error(`Could not provision ${name}: ${created.status} ${created.text}`);
  const result = { id: created.body.id, email, name: `${name} (fictional)`, activationUrl: created.body.activationUrl, client: null };
  if (activate) {
    const redeemed = await anon().req('POST', '/api/v1/activations/redeem', { token: tokenOf(created.body.activationUrl), password: EXEC_PASSWORD });
    if (redeemed.status !== 204) throw new Error(`Could not activate ${name}: ${redeemed.status} ${redeemed.text}`);
  }
  if (signIn) {
    result.client = new Client(name);
    const s = await result.client.signIn(email, EXEC_PASSWORD);
    if (s.status !== 200) throw new Error(`Could not sign in ${name}: ${s.status} ${s.error ?? ''}`);
  }
  return result;
}

/** Direct Firestore REST call with an end-user ID token (or none), bypassing the API. */
async function directFirestore(method, docPath, idToken, body) {
  const headers = { 'Content-Type': 'application/json' };
  if (idToken) headers.Authorization = `Bearer ${idToken}`;
  const url = `${FIRESTORE}/v1/projects/${PROJECT}/databases/(default)/documents/${docPath}`;
  try {
    const r = await fetch(url, { method, headers, body: body ? JSON.stringify(body) : undefined });
    return r.status;
  } catch {
    return 0; // Firestore emulator REST endpoint not reachable
  }
}

/** Historical fixture visit written with the Admin SDK (dates outside the API's 7-day window). */
async function seedVisit({ teamId, executiveId, place, outcome = 'met', note = null, at, location = null }) {
  const id = randomUUID();
  const submissionId = randomUUID();
  const loc = location ?? { status: 'unavailable', latitude: null, longitude: null, accuracyMetres: null };
  const t = Timestamp.fromDate(new Date(at));
  const batch = db.batch();
  batch.create(db.collection('visits').doc(id), {
    teamId, executiveId, placeId: place.id, submissionId, requestFingerprint: `fixture-${RUN}`,
    recordedPlaceName: place.name, recordedPlaceType: place.type, outcome, note, visitedAtUtc: t, receivedAtUtc: t,
    locationStatus: loc.status, latitude: loc.latitude, longitude: loc.longitude, accuracyMetres: loc.accuracyMetres,
  });
  batch.create(db.collection('visitSubmissions').doc(`${teamId}_${executiveId}_${submissionId}`), {
    visitId: id, requestFingerprint: `fixture-${RUN}`, teamId, executiveId, submissionId,
  });
  await batch.commit();
  return id;
}

function parseCsv(text) {
  if (text.charCodeAt(0) === 0xfeff) text = text.slice(1);
  const rows = [];
  let row = [], field = '', quoted = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (quoted) {
      if (c === '"' && text[i + 1] === '"') { field += '"'; i++; } else if (c === '"') quoted = false; else field += c;
    } else if (c === '"') quoted = true;
    else if (c === ',') { row.push(field); field = ''; }
    else if (c === '\r' && text[i + 1] === '\n') { row.push(field); rows.push(row); row = []; field = ''; i++; }
    else if (c === '\n') { row.push(field); rows.push(row); row = []; field = ''; }
    else field += c;
  }
  if (field !== '' || row.length) { row.push(field); rows.push(row); }
  return rows;
}
const csvIds = (r) => parseCsv(r.text).slice(1).map((f) => f[0]);
const qs = (p) => { const s = new URLSearchParams(Object.entries(p).filter(([, v]) => v !== undefined && v !== null).map(([k, v]) => [k, String(v)])).toString(); return s ? `?${s}` : ''; };
const report = (c, p = {}) => c.req('GET', `/api/v1/reports/visits${qs(p)}`);
const exportCsv = (c, p = {}) => c.req('GET', `/api/v1/reports/visits/export${qs(p)}`);
async function allPages(c, p) {
  const pages = [];
  for (let page = 1; ; page++) {
    const r = await report(c, { ...p, page, pageSize: 50 });
    pages.push(r);
    if (r.status !== 200 || page * 50 >= r.body.totalVisits) break;
  }
  return pages;
}
const at = (lat, lon, acc) => ({ status: 'captured', latitude: lat, longitude: lon, accuracyMetres: acc });
const noLocation = { status: 'unavailable', latitude: null, longitude: null, accuracyMetres: null };
const minutesAgo = (m) => new Date(Date.now() - m * 60_000).toISOString();
const visit = (placeId, o = {}) => ({ submissionId: randomUUID(), placeId, outcome: 'met', note: null, visitedAtUtc: minutesAgo(1), location: at(12.9716, 77.5946, 18.5), ...o });
const visitsBySubmission = async (submissionId) => (await db.collection('visits').where('submissionId', '==', submissionId).get()).docs;
const kolkataToday = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
const tsKey = (t) => `${t.seconds}.${t.nanoseconds}`;

// ---------------------------------------------------------------- run
async function main() {
  const started = new Date().toISOString();

  section('F031-01', 'Converted service reachable');
  const health = await anon().req('GET', '/health');
  const status = await anon().req('GET', '/api/v1/status');
  const unknown = await anon().req('GET', '/api/v1/no-such-route');
  check('Hosting rewrites reach the api function: /health, /api/v1/status, unknown route 404',
    health.status === 200 && health.text === 'Healthy' && status.body?.status === 'ready' && unknown.status === 404 && code(unknown) === 'not_found');
  check('API responses are no-store', status.headers.get('cache-control') === 'no-store');

  const ownerA = new Client('owner A');
  const ownerB = new Client('owner B');
  const sa = await ownerA.signIn(OWNER_A, OWNER_PASSWORD);
  const sb = await ownerB.signIn(OWNER_B, OWNER_PASSWORD);
  if (sa.status !== 200 || sb.status !== 200) {
    console.error(`Owner sign-in failed (A ${sa.status} ${sa.error ?? ''}, B ${sb.status} ${sb.error ?? ''}). Run fv-admin.mjs bootstrap-owner or set-owner-password first.`);
    process.exit(2);
  }
  const A = sa.session;
  const B = sb.session;
  check('Owners sign in with Firebase Auth; session comes from server-owned data',
    A.role === 'owner' && B.role === 'owner' && A.teamId !== B.teamId && A.timeZone === 'Asia/Kolkata', `team A ${A.teamId}, team B ${B.teamId}`);

  // ---------------- F031-02 account lifecycle
  section('F031-02', 'Account lifecycle');
  const e1Email = `e1.${RUN}@example.test`;
  const bad = await ownerA.req('POST', '/api/v1/admin/executives', { displayName: '', email: 'not-an-email' });
  check('Invalid provisioning is 400 with field errors', bad.status === 400 && code(bad) === 'validation_failed' && bad.body.errors.displayName && bad.body.errors.email);
  const created = await ownerA.req('POST', '/api/v1/admin/executives', { displayName: '  E1 (fictional) ', email: e1Email });
  const e1 = created.body?.id;
  check('Owner provisions an executive: 201, pending, activation link', created.status === 201 && created.body.status === 'pending_activation' &&
    created.body.displayName === 'E1 (fictional)' && /\/activate#token=/.test(created.body.activationUrl) && !!created.body.invitationExpiresAtUtc);
  const dup = await ownerA.req('POST', '/api/v1/admin/executives', { displayName: 'Dup', email: e1Email.toUpperCase() });
  check('Duplicate email (any case) is 409 duplicate_account', dup.status === 409 && code(dup) === 'duplicate_account');
  const e1Doc = (await db.collection('accounts').doc(e1).get()).data();
  check('Pending account has no Firebase credential and cannot sign in',
    e1Doc.status === 'pending_activation' && e1Doc.authUid === null && !(await authSignIn(e1Email, EXEC_PASSWORD)).ok);
  const firstLink = created.body.activationUrl;
  const reissue = await ownerA.req('POST', `/api/v1/admin/executives/${e1}/activation`);
  check('Owner reissues: 200 with a new link', reissue.status === 200 && reissue.body.activationUrl !== firstLink);
  const oldLink = await anon().req('POST', '/api/v1/activations/redeem', { token: tokenOf(firstLink), password: EXEC_PASSWORD });
  check('Old link is rejected (400 invalid_activation)', oldLink.status === 400 && code(oldLink) === 'invalid_activation');
  const shortPw = await anon().req('POST', '/api/v1/activations/redeem', { token: tokenOf(reissue.body.activationUrl), password: 'short' });
  check('Too-short password is 400 validation_failed and keeps the link usable', shortPw.status === 400 && code(shortPw) === 'validation_failed');
  const concurrent = await Promise.all([1, 2, 3].map(() =>
    anon().req('POST', '/api/v1/activations/redeem', { token: tokenOf(reissue.body.activationUrl), password: EXEC_PASSWORD })));
  const statuses = concurrent.map((r) => r.status).sort();
  check('Concurrent redemption: exactly one 204', statuses.filter((s) => s === 204).length === 1 && statuses.filter((s) => s === 400).length === 2, statuses.join(', '));
  const e1After = (await db.collection('accounts').doc(e1).get()).data();
  check('Account active with authUid = account ID; activation audited exactly once',
    e1After.status === 'active' && e1After.authUid === e1 && (await auditCount(e1, 'account_activated')) === 1);
  const used = await anon().req('POST', '/api/v1/activations/redeem', { token: tokenOf(reissue.body.activationUrl), password: EXEC_PASSWORD });
  const unknownToken = await anon().req('POST', '/api/v1/activations/redeem', { token: 'x'.repeat(43), password: EXEC_PASSWORD });
  check('Used link and unknown token get the same invalid_activation', used.status === 400 && unknownToken.status === 400 && code(unknownToken) === 'invalid_activation');
  const reissueActive = await ownerA.req('POST', `/api/v1/admin/executives/${e1}/activation`);
  check('Reissue for an active account is 409 activation_reissue_ineligible', reissueActive.status === 409 && code(reissueActive) === 'activation_reissue_ineligible');
  const e1Client = new Client('E1');
  const e1Session = await e1Client.signIn(e1Email, EXEC_PASSWORD);
  check('Activated executive signs in with own team context', e1Session.status === 200 && e1Session.session.role === 'executive' && e1Session.session.teamId === A.teamId);
  const trail = (await db.collection('auditEvents').where('targetAccountId', '==', e1).get()).docs.map((d) => d.data()).sort((x, y) => x.occurredAtUtc.toMillis() - y.occurredAtUtc.toMillis());
  check('Audit trail: provisioned → reissued → activated', trail.map((t) => t.action).join(',') === 'executive_provisioned,invitation_reissued,account_activated' &&
    trail.every((t) => t.teamId === A.teamId));

  // Expired link
  const exp = await ownerA.req('POST', '/api/v1/admin/executives', { displayName: 'Expiring (fictional)', email: `exp.${RUN}@example.test` });
  const expActs = await db.collection('activations').where('accountId', '==', exp.body.id).get();
  await expActs.docs[0].ref.update({ expiresAtUtc: Timestamp.fromMillis(Date.now() - 1000) });
  const expired = await anon().req('POST', '/api/v1/activations/redeem', { token: tokenOf(exp.body.activationUrl), password: EXEC_PASSWORD });
  check('Expired link is rejected and the account stays pending', expired.status === 400 &&
    (await db.collection('accounts').doc(exp.body.id).get()).get('status') === 'pending_activation');

  // Activation interrupted after the credential step: access must stay denied until the commit.
  const half = await ownerA.req('POST', '/api/v1/admin/executives', { displayName: 'Half (fictional)', email: `half.${RUN}@example.test` });
  await adminAuth.createUser({ uid: half.body.id, email: `half.${RUN}@example.test`, password: EXEC_PASSWORD });
  const halfClient = new Client('half');
  const halfSession = await halfClient.signIn(`half.${RUN}@example.test`, EXEC_PASSWORD);
  check('A Firebase credential without completed activation gets no access (401)', halfSession.status === 401);
  // A live claim from another request blocks redemption; after it expires the link works and the step is repeatable.
  const halfAct = (await db.collection('activations').where('accountId', '==', half.body.id).get()).docs[0];
  await halfAct.ref.update({ claim: { id: 'other', expiresAtUtc: Timestamp.fromMillis(Date.now() + 60_000) } });
  const blocked = await anon().req('POST', '/api/v1/activations/redeem', { token: tokenOf(half.body.activationUrl), password: EXEC_PASSWORD });
  await halfAct.ref.update({ claim: { id: 'other', expiresAtUtc: Timestamp.fromMillis(Date.now() - 1) } });
  const resumed = await anon().req('POST', '/api/v1/activations/redeem', { token: tokenOf(half.body.activationUrl), password: EXEC_PASSWORD });
  check('A live claim blocks redemption; after expiry the activation completes (retry-safe)', blocked.status === 400 && resumed.status === 204 &&
    (await db.collection('accounts').doc(half.body.id).get()).get('status') === 'active');

  // Deactivation
  const placeA = (await ownerA.req('POST', '/api/v1/admin/places', { name: `Lifecycle Clinic ${RUN}`, type: 'doctor_clinic' })).body;
  const before = await e1Client.req('GET', '/api/v1/places');
  const off = await ownerA.req('POST', `/api/v1/admin/executives/${e1}/deactivate`);
  const stalePlaces = await e1Client.req('GET', '/api/v1/places');
  const staleSession = await e1Client.req('GET', '/api/v1/session');
  const user = await adminAuth.getUser(e1);
  check('Deactivation ends the existing session at once (401 session_ended)', before.status === 200 && off.status === 204 &&
    stalePlaces.status === 401 && code(stalePlaces) === 'session_ended' && staleSession.status === 401, `places ${stalePlaces.status} ${code(stalePlaces)}`);
  check('Firebase credential disabled and refresh tokens revoked', user.disabled === true && !!user.tokensValidAfterTime);
  const reSignIn = await authSignIn(e1Email, EXEC_PASSWORD);
  check('Deactivated executive cannot sign in again', !reSignIn.ok, reSignIn.error ?? '');
  const repeat = await ownerA.req('POST', `/api/v1/admin/executives/${e1}/deactivate`);
  check('Repeated deactivation is 204 with no extra audit', repeat.status === 204 && (await auditCount(e1, 'executive_deactivated')) === 1);
  const pend = await ownerA.req('POST', '/api/v1/admin/executives', { displayName: 'Pending Off (fictional)', email: `pendoff.${RUN}@example.test` });
  await ownerA.req('POST', `/api/v1/admin/executives/${pend.body.id}/deactivate`);
  const pendRedeem = await anon().req('POST', '/api/v1/activations/redeem', { token: tokenOf(pend.body.activationUrl), password: EXEC_PASSWORD });
  check('Deactivating a pending executive invalidates the invitation', pendRedeem.status === 400);
  const ownerTarget = await ownerA.req('POST', `/api/v1/admin/executives/${A.accountId}/deactivate`);
  check('Executive deactivation route cannot target an owner (404)', ownerTarget.status === 404);
  const list = await ownerA.req('GET', '/api/v1/admin/executives');
  const listed = list.body.find((x) => x.id === e1);
  check('Inactive executive stays listed for history', listed?.status === 'inactive' && listed.invitationExpiresAtUtc === null);

  // ---------------- F031-03 team isolation
  section('F031-03', 'Team isolation and direct access');
  const execA = await provisionExecutive(ownerA, 'IsoA');
  const ownerOps = {
    createPlace: await execA.client.req('POST', '/api/v1/admin/places', { name: 'X', type: 'office' }),
    editPlace: await execA.client.req('PUT', `/api/v1/admin/places/${placeA.id}`, { name: 'X', type: 'office' }),
    listExecutives: await execA.client.req('GET', '/api/v1/admin/executives'),
    addExecutive: await execA.client.req('POST', '/api/v1/admin/executives', { displayName: 'X', email: `x.${RUN}@example.test` }),
    deactivateExecutive: await execA.client.req('POST', `/api/v1/admin/executives/${execA.id}/deactivate`),
    adminPlaces: await execA.client.req('GET', '/api/v1/admin/places'),
    report: await execA.client.req('GET', '/api/v1/reports/visits'),
    export: await execA.client.req('GET', '/api/v1/reports/visits/export'),
  };
  check('Executive gets 403 on every owner operation', Object.values(ownerOps).every((r) => r.status === 403 && code(r) === 'forbidden'),
    Object.entries(ownerOps).map(([k, r]) => `${k}=${r.status}`).join(' '));
  check('Wrong-role attempts changed nothing', (await db.collection('places').doc(placeA.id).get()).get('name') === placeA.name &&
    (await db.collection('accounts').doc(execA.id).get()).get('status') === 'active');
  const placeB = (await ownerB.req('POST', '/api/v1/admin/places', { name: `Harbour Pharmacy ${RUN}`, type: 'medical_store' })).body;
  const cross = {
    editPlace: await ownerB.req('PUT', `/api/v1/admin/places/${placeA.id}`, { name: 'Hijack', type: 'office' }),
    deactivatePlace: await ownerB.req('POST', `/api/v1/admin/places/${placeA.id}/deactivate`),
    reissue: await ownerB.req('POST', `/api/v1/admin/executives/${execA.id}/activation`),
    deactivateExec: await ownerB.req('POST', `/api/v1/admin/executives/${execA.id}/deactivate`),
    executiveFilter: await report(ownerB, { executiveId: execA.id }),
  };
  check('Owner B gets 404 for team A IDs', Object.values(cross).every((r) => r.status === 404), Object.entries(cross).map(([k, r]) => `${k}=${r.status}`).join(' '));
  const bPlaces = await ownerB.req('GET', '/api/v1/admin/places');
  const bExecs = await ownerB.req('GET', '/api/v1/admin/executives');
  const bTeams = new Set([...(await db.getAll(...bPlaces.body.map((p) => db.collection('places').doc(p.id)))).map((s) => s.get('teamId')),
    ...(await Promise.all(bExecs.body.map((e) => db.collection('accounts').doc(e.id).get()))).map((s) => s.get('teamId'))]);
  check('Owner B lists contain only team B records', bTeams.size === 1 && bTeams.has(B.teamId) && !bPlaces.body.some((p) => p.id === placeA.id));
  const lookA = await execA.client.req('GET', '/api/v1/places');
  check('Executive place lookup is limited to own active team places', lookA.body.some((p) => p.id === placeA.id) && !lookA.body.some((p) => p.id === placeB.id));
  const wildcard = await execA.client.req('GET', `/api/v1/places?q=${encodeURIComponent('%')}`);
  check('Search text is literal (no wildcard injection)', wildcard.status === 200 && wildcard.body.every((p) => p.name.includes('%')));
  const anonOps = [await anon().req('GET', '/api/v1/session'), await anon().req('GET', '/api/v1/admin/places'), await anon().req('POST', '/api/v1/visits', visit(placeA.id)),
    await anon().req('GET', '/api/v1/reports/visits')];
  check('Anonymous calls are 401 not_signed_in', anonOps.every((r) => r.status === 401 && code(r) === 'not_signed_in'));
  const forged = new Client('forged'); forged.token = 'eyJhbGciOiJub25lIn0.eyJ1c2VyX2lkIjoieCJ9.';
  check('A forged token is rejected (401)', (await forged.req('GET', '/api/v1/session')).status === 401);

  // Direct Firestore access with a signed-in user's token, bypassing the API (deny-by-default rules).
  const ownerToken = ownerA.token;
  const direct = {
    readAccountOwner: await directFirestore('GET', `accounts/${A.accountId}`, ownerToken),
    readAccountExec: await directFirestore('GET', `accounts/${execA.id}`, execA.client.token),
    listVisits: await directFirestore('GET', 'visits', ownerToken),
    readPlaceAnon: await directFirestore('GET', `places/${placeA.id}`, null),
    writeVisit: await directFirestore('PATCH', `visits/${randomUUID()}`, execA.client.token, { fields: { teamId: { stringValue: A.teamId } } }),
    writeAccount: await directFirestore('PATCH', `accounts/${execA.id}`, execA.client.token, { fields: { role: { stringValue: 'owner' } } }),
  };
  check('Direct Firestore reads and writes are denied by security rules (403)', Object.values(direct).every((s) => s === 403),
    Object.entries(direct).map(([k, s]) => `${k}=${s}`).join(' '));
  check('Role escalation attempt left the account unchanged', (await db.collection('accounts').doc(execA.id).get()).get('role') === 'executive');

  // ---------------- F031-04 visit save and retry
  section('F031-04', 'Visit save, retry and own history');
  const office = (await ownerA.req('POST', '/api/v1/admin/places', { name: `Hill Road Office ${RUN}`, type: 'office' })).body;
  const store = (await ownerA.req('POST', '/api/v1/admin/places', { name: `Riverfront Medical Store ${RUN}`, type: 'medical_store' })).body;
  const closing = (await ownerA.req('POST', '/api/v1/admin/places', { name: `Old Market Clinic ${RUN}`, type: 'doctor_clinic' })).body;
  const meera = await provisionExecutive(ownerA, 'Meera');
  const arun = await provisionExecutive(ownerA, 'Arun');
  const kiran = await provisionExecutive(ownerB, 'Kiran');
  const vOffice = visit(office.id, { note: '  Discussed quarterly order.\r\nFollow up next week.  ', location: at(12.9352, 77.6245, 12) });
  const vClinic = visit(placeA.id, { outcome: 'follow_up_needed', location: at(12.9716, 77.5946, 35.25) });
  const vStore = visit(store.id, { outcome: 'contact_unavailable', location: noLocation });
  const saves = [await meera.client.req('POST', '/api/v1/visits', vOffice), await meera.client.req('POST', '/api/v1/visits', vClinic), await meera.client.req('POST', '/api/v1/visits', vStore)];
  check('Save at Office, Doctor/Clinic and Medical Store each returns 201', saves.every((r) => r.status === 201), saves.map((r) => r.status).join(', '));
  const [rowOffice] = (await visitsBySubmission(vOffice.submissionId)).map((d) => d.data());
  const [rowStore] = (await visitsBySubmission(vStore.submissionId)).map((d) => d.data());
  check('Stored with recorded place name/type, session identity and server receipt time',
    rowOffice.recordedPlaceName === office.name && rowOffice.recordedPlaceType === 'office' && rowOffice.executiveId === meera.id && rowOffice.teamId === A.teamId &&
    Math.abs(rowOffice.receivedAtUtc.toMillis() - Date.now()) < 120_000 && rowOffice.visitedAtUtc.toDate().toISOString() === new Date(vOffice.visitedAtUtc).toISOString());
  check('Captured location stores coordinates and accuracy; unavailable stores nulls',
    rowOffice.latitude === 12.9352 && rowOffice.longitude === 77.6245 && rowOffice.accuracyMetres === 12 &&
    rowStore.locationStatus === 'unavailable' && rowStore.latitude === null && rowStore.longitude === null && rowStore.accuracyMetres === null);
  check('Note trimmed with line endings normalized', rowOffice.note === 'Discussed quarterly order.\nFollow up next week.');
  check('Response has no coordinates', !('latitude' in saves[0].body) && saves[0].body.placeName === office.name);
  const invalid = {
    missingSubmission: visit(placeA.id, { submissionId: undefined }), missingPlace: visit(undefined), badOutcome: visit(placeA.id, { outcome: 'visited' }),
    noteTooLong: visit(placeA.id, { note: 'x'.repeat(501) }),
    capturedWithoutCoordinates: visit(placeA.id, { location: { status: 'captured', latitude: null, longitude: 77.5, accuracyMetres: 10 } }),
    unavailableWithCoordinates: visit(placeA.id, { location: { status: 'unavailable', latitude: 12.9, longitude: 77.5, accuracyMetres: 10 } }),
    latitudeOutOfRange: visit(placeA.id, { location: at(91, 77.5, 10) }), negativeAccuracy: visit(placeA.id, { location: at(12.9, 77.5, -1) }),
    unknownStatus: visit(placeA.id, { location: { ...noLocation, status: 'denied' } }), missingLocation: visit(placeA.id, { location: undefined }),
    futureTime: visit(placeA.id, { visitedAtUtc: new Date(Date.now() + 3_600_000).toISOString() }),
    oldTime: visit(placeA.id, { visitedAtUtc: new Date(Date.now() - 8 * 86_400_000).toISOString() }),
    nonUtc: visit(placeA.id, { visitedAtUtc: '2026-11-24T10:00:00+05:30' }),
  };
  const invalidResults = {};
  for (const [k, b] of Object.entries(invalid)) invalidResults[k] = await meera.client.req('POST', '/api/v1/visits', b);
  check('Invalid input is 400 validation_failed with field errors',
    Object.values(invalidResults).every((r) => r.status === 400 && code(r) === 'validation_failed' && Object.keys(r.body.errors ?? {}).length > 0),
    Object.entries(invalidResults).map(([k, r]) => `${k}=${r.status}`).join(' '));
  const otherTeamPlace = await meera.client.req('POST', '/api/v1/visits', visit(placeB.id));
  const unknownPlace = await meera.client.req('POST', '/api/v1/visits', visit(randomUUID()));
  check('Another team\'s place or an unknown place is 404', otherTeamPlace.status === 404 && unknownPlace.status === 404);

  // Lost response after commit, then concurrent replays
  const lost = visit(placeA.id, { location: at(12.95, 77.6, 22) });
  const first = await meera.client.req('POST', '/api/v1/visits', lost);
  const [committed] = await visitsBySubmission(lost.submissionId);
  const replays = await Promise.all(Array.from({ length: 5 }, () => meera.client.req('POST', '/api/v1/visits', lost)));
  const afterReplay = await visitsBySubmission(lost.submissionId);
  evidence.replay = { firstStatus: first.status, replayStatuses: replays.map((r) => r.status), storedRows: afterReplay.length };
  check('Concurrent identical replays return 200 with the original visit', first.status === 201 && replays.every((r) => r.status === 200 && r.body.id === committed.id),
    replays.map((r) => r.status).join(', '));
  check('Exactly one stored visit; receipt time unchanged', afterReplay.length === 1 && tsKey(afterReplay[0].get('receivedAtUtc')) === tsKey(committed.get('receivedAtUtc')));
  const racing = visit(store.id, { outcome: 'follow_up_needed' });
  const race = await Promise.all(Array.from({ length: 6 }, () => meera.client.req('POST', '/api/v1/visits', racing)));
  const raceStatuses = race.map((r) => r.status).sort();
  evidence.concurrentFirstSaves = raceStatuses;
  check('Concurrent first saves: one 201, the rest 200, one stored visit',
    raceStatuses.filter((s) => s === 201).length === 1 && raceStatuses.filter((s) => s === 200).length === 5 && new Set(race.map((r) => r.body?.id)).size === 1 &&
    (await visitsBySubmission(racing.submissionId)).length === 1, raceStatuses.join(', '));
  const conflict = await meera.client.req('POST', '/api/v1/visits', { ...lost, outcome: 'contact_unavailable' });
  check('Changed content with the same submission ID is 409 submission_conflict; stored visit unchanged',
    conflict.status === 409 && code(conflict) === 'submission_conflict' && (await visitsBySubmission(lost.submissionId))[0].get('outcome') === 'met');
  const sameIdOther = await arun.client.req('POST', '/api/v1/visits', { ...lost });
  check('Same submission ID from another executive is a separate visit', sameIdOther.status === 201 && sameIdOther.body.id !== committed.id);
  const beforeClose = visit(closing.id);
  const acceptedClose = await meera.client.req('POST', '/api/v1/visits', beforeClose);
  await ownerA.req('POST', `/api/v1/admin/places/${closing.id}/deactivate`);
  const replayClosed = await meera.client.req('POST', '/api/v1/visits', beforeClose);
  const newClosed = await meera.client.req('POST', '/api/v1/visits', visit(closing.id));
  check('Accepted save replays with 200 after place deactivation; a new save is 409 place_inactive',
    acceptedClose.status === 201 && replayClosed.status === 200 && replayClosed.body.id === acceptedClose.body.id && newClosed.status === 409 && code(newClosed) === 'place_inactive');

  // Own history and isolation
  const spoof = visit(placeA.id, { executiveId: arun.id, teamId: B.teamId, visitedAtUtc: minutesAgo(2) });
  const spoofSaved = await meera.client.req('POST', '/api/v1/visits', spoof);
  const [spoofRow] = await visitsBySubmission(spoof.submissionId);
  check('Identity fields in the body cannot change ownership', spoofSaved.status === 201 && spoofRow.get('executiveId') === meera.id && spoofRow.get('teamId') === A.teamId);
  const kiranSaved = await kiran.client.req('POST', '/api/v1/visits', visit(placeB.id, { location: noLocation, outcome: 'contact_unavailable' }));
  const earlier = await meera.client.req('POST', '/api/v1/visits', visit(placeA.id, { visitedAtUtc: new Date(Date.now() - 2 * 86_400_000).toISOString() }));
  const m1 = await meera.client.req('GET', '/api/v1/visits/mine/today');
  const m2 = await arun.client.req('GET', '/api/v1/visits/mine/today');
  const m3 = await kiran.client.req('GET', '/api/v1/visits/mine/today');
  const own = async (id) => (await db.collection('visits').where('executiveId', '==', id).get()).docs
    .filter((d) => new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(d.get('visitedAtUtc').toDate()) === kolkataToday()).map((d) => d.id).sort();
  const ids = (r) => r.body.items.map((v) => v.id).sort();
  check('Business date and time zone from the team', m1.body.businessDate === kolkataToday() && m1.body.timeZone === 'Asia/Kolkata');
  check('Each executive sees exactly their own visits for today', JSON.stringify(ids(m1)) === JSON.stringify(await own(meera.id)) &&
    JSON.stringify(ids(m2)) === JSON.stringify(await own(arun.id)) && JSON.stringify(ids(m3)) === JSON.stringify([kiranSaved.body.id]),
    `Meera ${m1.body.items.length}, Arun ${m2.body.items.length}, Kiran ${m3.body.items.length}`);
  check('Earlier-day visit saved but not in today\'s list; newest first', earlier.status === 201 && !ids(m1).includes(earlier.body.id) &&
    JSON.stringify(m1.body.items.map((v) => v.visitedAtUtc)) === JSON.stringify(m1.body.items.map((v) => v.visitedAtUtc).sort().reverse()));
  const ownerVisit = await ownerA.req('POST', '/api/v1/visits', visit(placeA.id));
  check('Owner gets 403 on executive visit routes', ownerVisit.status === 403 && (await ownerA.req('GET', '/api/v1/visits/mine/today')).status === 403);
  const arunVisit = visit(store.id, { visitedAtUtc: minutesAgo(3) });
  await arun.client.req('POST', '/api/v1/visits', arunVisit);
  await ownerA.req('POST', `/api/v1/admin/executives/${arun.id}/deactivate`);
  const arunReplay = await arun.client.req('POST', '/api/v1/visits', arunVisit);
  check('Replay after executive deactivation is denied (401 session_ended); the visit is kept',
    arunReplay.status === 401 && code(arunReplay) === 'session_ended' && (await visitsBySubmission(arunVisit.submissionId)).length === 1);

  // ---------------- F031-06 reports (fresh fixture)
  section('F031-06', 'Reports: midnight, history, CSV');
  const devi = await provisionExecutive(ownerA, 'Devi', { signIn: false });
  const ravi = await provisionExecutive(ownerA, 'Ravi', { signIn: false });
  const midClinic = (await ownerA.req('POST', '/api/v1/admin/places', { name: `Midnight Clinic ${RUN}`, type: 'doctor_clinic' })).body;
  const canal = (await ownerA.req('POST', '/api/v1/admin/places', { name: `Canal Street Office ${RUN}`, type: 'office' })).body;
  const vBefore = await seedVisit({ teamId: A.teamId, executiveId: devi.id, place: midClinic, at: '2026-11-19T18:29:59Z' });
  const vMiddle = await seedVisit({ teamId: A.teamId, executiveId: devi.id, place: midClinic, at: '2026-11-19T18:30:00Z', location: at(12.9716, 77.5946, 14) });
  const vAfter = await seedVisit({ teamId: A.teamId, executiveId: devi.id, place: midClinic, at: '2026-11-20T18:30:00Z' });
  const day20 = await report(ownerA, { from: '2026-11-20', to: '2026-11-20', executiveId: devi.id });
  const csv20 = await exportCsv(ownerA, { from: '2026-11-20', to: '2026-11-20', executiveId: devi.id });
  const rows20 = parseCsv(csv20.text);
  evidence.midnight = { expected: { '2026-11-19': [vBefore], '2026-11-20': [vMiddle], '2026-11-21': [vAfter] }, observed20: day20.body.items.map((i) => i.id), csv20: csvIds(csv20) };
  check('20 Nov contains only the 18:30:00Z visit; groups agree', day20.body.totalVisits === 1 && day20.body.items[0].id === vMiddle &&
    JSON.stringify(day20.body.byDay) === JSON.stringify([{ date: '2026-11-20', count: 1 }]) && day20.body.byExecutive[0].executiveName === devi.name);
  check('CSV: header, the same single row, local time with offset', rows20[0].join(',') === CSV_HEADER && rows20.length === 2 && rows20[1][0] === vMiddle &&
    rows20[1][1] === '2026-11-20T00:00:00+05:30');
  const range = await report(ownerA, { from: '2026-11-19', to: '2026-11-21', executiveId: devi.id });
  check('Three-day range groups by local date; newest first', JSON.stringify(range.body.byDay.map((d) => d.date)) === '["2026-11-19","2026-11-20","2026-11-21"]' &&
    range.body.items.map((i) => i.id).join() === [vAfter, vMiddle, vBefore].join());
  const teamPages = await allPages(ownerA, { from: '2026-11-20', to: '2026-11-20' });
  const pageIds = teamPages.flatMap((r) => r.body.items.map((i) => i.id));
  const teamCsv = csvIds(await exportCsv(ownerA, { from: '2026-11-20', to: '2026-11-20' }));
  const dbCount = (await db.collection('visits').where('teamId', '==', A.teamId).where('visitedAtUtc', '>=', Timestamp.fromDate(new Date('2026-11-19T18:30:00Z')))
    .where('visitedAtUtc', '<', Timestamp.fromDate(new Date('2026-11-20T18:30:00Z'))).get()).size;
  evidence.teamReconciliation20Nov = { total: teamPages[0].body.totalVisits, byDaySum: sum(teamPages[0].body.byDay), byExecutiveSum: sum(teamPages[0].body.byExecutive), paged: pageIds.length, csv: teamCsv.length, firestore: dbCount };
  check('Team-wide 20 Nov: total = groups = paged rows = CSV rows = Firestore', teamPages[0].body.totalVisits === dbCount && sum(teamPages[0].body.byDay) === dbCount &&
    sum(teamPages[0].body.byExecutive) === dbCount && pageIds.length === dbCount && JSON.stringify(teamCsv) === JSON.stringify(pageIds), JSON.stringify(evidence.teamReconciliation20Nov));

  const notes = ['Plain business note', 'Comma, inside the note', 'Quote "inside" the note', 'Line one\nLine two', '=SUM(1,2)', '+91 98765 43210', '-follow up', '@team please check', '\tTabbed start', null];
  const expectedNote = (n) => (n === null ? '' : /^[=+\-@\t\r]/.test(n) ? `'${n}` : n);
  const seeded = [];
  for (let i = 0; i < 120; i++) {
    const t = new Date(Date.parse('2026-11-17T03:30:00Z') + i * 4 * 60_000).toISOString();
    const loc = i % 3 === 0 ? noLocation : at(12.931234, 77.612345, 9.5);
    seeded.push({ id: await seedVisit({ teamId: A.teamId, executiveId: ravi.id, place: canal, outcome: i % 2 ? 'follow_up_needed' : 'met', note: notes[i % 10], at: t, location: loc }), note: notes[i % 10], at: t });
  }
  await ownerA.req('PUT', `/api/v1/admin/places/${canal.id}`, { name: `Canal Street Clinic ${RUN}`, type: 'doctor_clinic' });
  await ownerA.req('POST', `/api/v1/admin/executives/${ravi.id}/deactivate`);
  const raviFilter = { from: '2026-11-17', to: '2026-11-17', executiveId: ravi.id };
  const pages = await allPages(ownerA, raviFilter);
  const items = pages.flatMap((p) => p.body.items);
  const order = [...seeded].sort((a, b) => (a.at < b.at ? 1 : -1)).map((s) => s.id);
  check('Inactive executive: 120 visits over 3 pages in stable order', pages.map((p) => p.body.items.length).join() === '50,50,20' && JSON.stringify(items.map((i) => i.id)) === JSON.stringify(order));
  check('Recorded place name and type kept after the place edit', items.every((i) => i.placeName === canal.name && i.placeType === 'office'));
  check('Place-type filter uses the recorded type', (await report(ownerA, { ...raviFilter, placeType: 'office' })).body.totalVisits === 120 &&
    (await report(ownerA, { ...raviFilter, placeType: 'doctor_clinic' })).body.totalVisits === 0);
  const fullCsv = await exportCsv(ownerA, { ...raviFilter, page: 3, pageSize: 50 });
  const parsed = parseCsv(fullCsv.text);
  const byId = new Map(parsed.slice(1).map((r) => [r[0], r]));
  writeFileSync('f031-sample.csv', fullCsv.text.split('\r\n').slice(0, 12).join('\r\n') + '\r\n');
  check('CSV ignores paging: all 120 rows in report order, 8 columns', parsed.length === 121 && JSON.stringify(parsed.slice(1).map((r) => r[0])) === JSON.stringify(order) && parsed.slice(1).every((r) => r.length === 8));
  check('CSV escaping and formula-prefix neutralization', seeded.every((s) => byId.get(s.id)?.[6] === expectedNote(s.note)));
  check('CSV omits coordinates, accuracy and email; UTF-8 BOM attachment, no-store',
    !fullCsv.text.includes('12.931234') && !fullCsv.text.includes('9.5') && !fullCsv.text.includes('@example.test') && fullCsv.text.charCodeAt(0) === 0xfeff &&
    /attachment/.test(fullCsv.headers.get('content-disposition') ?? '') && /text\/csv; charset=utf-8/.test(fullCsv.headers.get('content-type') ?? '') && fullCsv.headers.get('cache-control') === 'no-store');
  const detail = await ownerA.req('GET', `/api/v1/reports/visits/${vMiddle}`);
  const bDetail = await ownerB.req('GET', `/api/v1/reports/visits/${vMiddle}`);
  check('Owner detail has coordinates and accuracy; other team gets 404', detail.body.location.latitude === 12.9716 && detail.body.location.accuracyMetres === 14 &&
    bDetail.status === 404 && !bDetail.text.includes('12.9716'));
  check('Page rows carry no coordinates', items.every((i) => !('latitude' in i) && !('location' in i)));
  const invalidReport = [await report(ownerA, { from: '2026-11-20' }), await report(ownerA, { from: '2026-11-21', to: '2026-11-20' }), await report(ownerA, { placeType: 'hospital' }),
    await report(ownerA, { pageSize: 101 }), await report(ownerA, { from: '2025-01-01', to: '2026-11-20' }), await report(ownerA, { executiveId: 'nope' })];
  check('Invalid filters and paging are 400 validation_failed', invalidReport.every((r) => r.status === 400 && code(r) === 'validation_failed'));
  const todayBefore = (await report(ownerA)).body.totalVisits;
  const lastSave = await kiran.client.req('POST', '/api/v1/visits', visit(placeB.id));
  const nisha = await provisionExecutive(ownerA, 'Nisha');
  const nishaSave = await nisha.client.req('POST', '/api/v1/visits', visit(store.id, { outcome: 'contact_unavailable', location: noLocation }));
  const confirmedAt = Date.now();
  let visibleMs = null;
  while (Date.now() - confirmedAt < 30_000) {
    const r = await report(ownerA, { executiveId: nisha.id });
    if (r.body.items.some((i) => i.id === nishaSave.body.id)) { visibleMs = Date.now() - confirmedAt; break; }
    await sleep(500);
  }
  const todayAfter = (await report(ownerA)).body.totalVisits;
  evidence.today = { visibleMsAfterConfirmation: visibleMs, totalBefore: todayBefore, totalAfter: todayAfter, teamBSaveStatus: lastSave.status };
  check('Unavailable-location save is counted in owner Today (team B save not counted)', nishaSave.status === 201 && visibleMs !== null && todayAfter === todayBefore + 1,
    `visible ${visibleMs} ms after confirmation; total ${todayBefore} -> ${todayAfter}`);

   // Activation throttling (sign-in throttling is Firebase Auth's own protection and is not emulated).
  section('F031-03', 'Activation throttling and forged forwarding headers');
  const { clientAddress } = await import('../../functions/lib/client-address.js');
  const addressCases = [
    ['header ignored when nothing trusted appends (emulator)', clientAddress('203.0.113.7', '10.0.0.1', 0), '10.0.0.1'],
    ['forged prefix cannot move the selected entry', clientAddress('6.6.6.6, 7.7.7.7, 1.2.3.4, 35.1.1.1', undefined, 2), '1.2.3.4'],
    ['same caller without a forged prefix', clientAddress('1.2.3.4, 35.1.1.1', undefined, 2), '1.2.3.4'],
    ['header shorter than the trusted part falls back to the socket', clientAddress('35.1.1.1', '10.0.0.1', 2), '10.0.0.1'],
  ];
  check('Caller address uses only entries appended by trusted infrastructure', addressCases.every(([, got, want]) => got === want),
    addressCases.map(([n, got]) => `${n}: ${got}`).join('; '));
  const forgedXff = () => `203.0.113.${1 + Math.floor(Math.random() * 254)}, 198.51.100.${1 + Math.floor(Math.random() * 254)}`;
  const redeemAs = (token, xff) => fetch(`${BASE}/api/v1/activations/redeem`, {
    method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Forwarded-For': xff }, body: JSON.stringify({ token, password: EXEC_PASSWORD }),
  }).then(async (r) => ({ status: r.status, code: (await r.json().catch(() => ({}))).code ?? '' }));
  // Start in a fresh minute window so earlier activations in the suite do not count.
  await sleep(60_000 - (Date.now() % 60_000) + 500);
  // Per link: one link, a different forged address on every attempt.
  const linkToken = randomUUID().replaceAll('-', '') + randomUUID().replaceAll('-', '').slice(0, 11);
  const perLink = [];
  for (let i = 0; i < 12; i++) perLink.push(await redeemAs(linkToken, forgedXff()));
  const linkStatuses = perLink.map((r) => r.status);
  evidence.activationPerLink = linkStatuses;
  check('One link: attempts beyond 10 per minute are refused even with a new forged address each time',
    linkStatuses.slice(0, 10).every((s) => s === 400) && linkStatuses.slice(10).every((s) => s === 429), linkStatuses.join(','));
  // Per caller: a new random link and a new forged address on every attempt, in waves of 5 (the local Functions emulator
  // times out on a large simultaneous burst). Up to 130 attempts so one minute-window exceeds the limit even across a boundary.
  const burst = [];
  while (burst.length < 130 && burst.filter((r) => r.status === 429).length < 5) {
    burst.push(...await Promise.all(Array.from({ length: 5 }, () => redeemAs(randomUUID().replaceAll('-', '') + 'abcdefghijk', forgedXff()))));
  }
  const throttled = burst.filter((r) => r.status === 429 && r.code === 'too_many_attempts').length;
  const firstRefusal = burst.findIndex((r) => r.status === 429) + 1;
  const burstStatuses = {};
  for (const r of burst) burstStatuses[r.status] = (burstStatuses[r.status] ?? 0) + 1;
  evidence.activationBurst = { attempts: burst.length, firstRefusalAtAttempt: firstRefusal, statuses: burstStatuses, forgedForwardedFor: true };
  check('Forged X-Forwarded-For values do not bypass the per-caller limit (429)', throttled > 0 && burst.every((r) => r.status === 400 || r.status === 429),
    `${throttled} of ${burst.length} throttled, first at attempt ${firstRefusal}; statuses ${JSON.stringify(burstStatuses)}`);
  // ---------------- summary
  const byCase = {};
  for (const r of results) byCase[r.case] = (byCase[r.case] ?? true) && r.pass;
  console.log('\n=== Summary');
  for (const [id, pass] of Object.entries(byCase)) console.log(`${id}: ${pass ? 'PASS' : 'FAIL'}`);
  const failed = results.filter((r) => !r.pass).length;
  console.log(`${results.length - failed} of ${results.length} checks passed.`);
  writeFileSync('f031-acceptance-evidence.json', JSON.stringify({
    phase: 'P3.1', started, finished: new Date().toISOString(), baseUrl: BASE, project: PROJECT, run: RUN,
    teams: { A: A.teamId, B: B.teamId }, ...evidence, summary: byCase, results,
    note: 'Firebase Emulator Suite. Fictional accounts, places and coordinates. No tokens or passwords recorded.',
  }, null, 2));
  console.log('Evidence written to f031-acceptance-evidence.json and f031-sample.csv');
  process.exit(failed ? 1 : 0);
}

main().catch((error) => {
  console.error('Test run stopped:', error.message);
  process.exit(2);
});