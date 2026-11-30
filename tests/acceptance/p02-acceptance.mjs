// P02 acceptance run: A03 (visit capture), A04 (retry safety), A05 (own-history isolation) and the
// API part of R02 (P01 schema upgrade, migration head). Runs against a live API and its PostgreSQL database.
// Run the P01 test first (npm.cmd test), wait one minute for its sign-in throttle to clear, then run this.
//
// Environment: same as p01-acceptance.mjs
//   FV_BASE_URL, FIELDVISIT_BOOTSTRAP_PASSWORD, FV_OWNER_A_EMAIL, FV_OWNER_B_EMAIL, PG* variables
//
// Evidence is written to p02-evidence.json. Invitation tokens, activation links and passwords are never recorded.
// Every account, place and coordinate is fictional.

import { randomUUID } from 'node:crypto';
import { writeFileSync } from 'node:fs';
import pg from 'pg';

// P3.2-RN deviation (documented): the head is P02_Visits, or P02_Visits followed only by the reviewed key-ring migration.
const acceptedHead = (ids) => /_P02_Visits$/.test(ids.at(-1) ?? '') ||
  (/_P32RN_DataProtectionKeys$/.test(ids.at(-1) ?? '') && /_P02_Visits$/.test(ids.at(-2) ?? ''));

const BASE = (process.env.FV_BASE_URL ?? 'http://127.0.0.1:5090').replace(/\/$/, '');
const OWNER_PASSWORD = process.env.FIELDVISIT_BOOTSTRAP_PASSWORD ?? '';
const OWNER_A = process.env.FV_OWNER_A_EMAIL ?? 'owner.a@example.test';
const OWNER_B = process.env.FV_OWNER_B_EMAIL ?? 'owner.b@example.test';
const RUN = Date.now().toString(36);
const EXEC_PASSWORD = `Pilot-${randomUUID()}`;

if (!OWNER_PASSWORD) {
  console.error('Set FIELDVISIT_BOOTSTRAP_PASSWORD to the owners\' password first.');
  process.exit(2);
}

const db = new pg.Client({
  host: process.env.PGHOST ?? 'localhost',
  port: Number(process.env.PGPORT ?? 5432),
  user: process.env.PGUSER ?? 'postgres',
  password: process.env.PGPASSWORD,
  database: process.env.PGDATABASE ?? 'fieldvisit_p01',
});

// ---------------------------------------------------------------- recording
const results = [];
const samples = {};
let currentCase = '';
function check(name, pass, detail = '') {
  results.push({ case: currentCase, check: name, pass: !!pass, detail });
  console.log(`${pass ? 'PASS' : 'FAIL'} ${currentCase} ${name}${detail ? `  (${detail})` : ''}`);
}
function section(id, title) {
  currentCase = id;
  console.log(`\n=== ${id} ${title}`);
}
const q = async (sql, params = []) => (await db.query(sql, params)).rows;
const one = async (sql, params = []) => (await q(sql, params))[0];
const count = async (sql, params = []) => Number((await one(sql, params)).count);

// ---------------------------------------------------------------- HTTP client with its own cookie jar
class Client {
  constructor(label) {
    this.label = label;
    this.cookies = new Map();
    this.csrf = null;
  }

  async req(method, path, body, { csrf = true } = {}) {
    const headers = { Accept: 'application/json' };
    if (body !== undefined) headers['Content-Type'] = 'application/json';
    if (method !== 'GET' && csrf) {
      if (!this.csrf) await this.refreshCsrf();
      headers['X-CSRF-TOKEN'] = this.csrf;
    }
    if (this.cookies.size) headers.Cookie = [...this.cookies].map(([k, v]) => `${k}=${v}`).join('; ');
    const response = await fetch(BASE + path, { method, headers, body: body === undefined ? undefined : JSON.stringify(body), redirect: 'manual' });
    for (const cookie of response.headers.getSetCookie()) {
      const [pair, ...attrs] = cookie.split(';');
      const at = pair.indexOf('=');
      const name = pair.slice(0, at).trim();
      const value = pair.slice(at + 1).trim();
      const expired = !value || attrs.some((a) => /expires=.*1970/i.test(a));
      if (expired) this.cookies.delete(name);
      else this.cookies.set(name, value);
    }
    const text = await response.text();
    let json = null;
    try { json = text ? JSON.parse(text) : null; } catch { /* not JSON */ }
    return { status: response.status, body: json, text, headers: response.headers };
  }

  async refreshCsrf() {
    const r = await this.req('GET', '/api/v1/session/csrf');
    this.csrf = r.body?.requestToken ?? null;
  }

  async signIn(email, password) {
    this.csrf = null;
    const r = await this.req('POST', '/api/v1/session', { email, password });
    this.csrf = null;
    return r;
  }
}

const code = (r) => r.body?.code ?? '';
const tokenOf = (activationUrl) => new URL(activationUrl).hash.replace(/^#token=/, '');
const sanitize = (r) => ({ status: r.status, body: r.body });

async function provisionExecutive(owner, name) {
  const email = `${name.toLowerCase()}.${RUN}@example.test`;
  const created = await owner.req('POST', '/api/v1/admin/executives', { displayName: `${name} (fictional)`, email });
  const redeemed = await new Client('anon').req('POST', '/api/v1/activations/redeem', { token: tokenOf(created.body.activationUrl), password: EXEC_PASSWORD });
  const client = new Client(name);
  const signIn = await client.signIn(email, EXEC_PASSWORD);
  if (created.status !== 201 || redeemed.status !== 204 || signIn.status !== 200) {
    throw new Error(`Could not set up executive ${name}: create ${created.status}, redeem ${redeemed.status}, sign-in ${signIn.status}. ` +
      'If sign-in is 429, wait one minute after the P01 test and run again.');
  }
  return { id: created.body.id, email, client };
}

// Fictional points in Bengaluru; accuracy in metres.
const at = (lat, lon, acc) => ({ status: 'captured', latitude: lat, longitude: lon, accuracyMetres: acc });
const noLocation = { status: 'unavailable', latitude: null, longitude: null, accuracyMetres: null };
const minutesAgo = (m) => new Date(Date.now() - m * 60_000).toISOString();

function visit(placeId, overrides = {}) {
  return {
    submissionId: randomUUID(),
    placeId,
    outcome: 'met',
    note: null,
    visitedAtUtc: minutesAgo(1),
    location: at(12.9716, 77.5946, 18.5),
    ...overrides,
  };
}

const rowCount = (submissionId) => count('SELECT count(*) FROM visits WHERE "SubmissionId" = $1', [submissionId]);
const visitRow = (submissionId) => one(
  `SELECT "Id", "TeamId", "ExecutiveId", "PlaceId", "RecordedPlaceName", "RecordedPlaceType", "Outcome", "Note", "LocationStatus",
          "Latitude", "Longitude", "AccuracyMetres", "VisitedAtUtc", "ReceivedAtUtc"::text AS received_exact,
          (extract(epoch FROM "ReceivedAtUtc") * 1000)::float8 AS received_ms
     FROM visits WHERE "SubmissionId" = $1`, [submissionId]);
const totalVisits = () => count('SELECT count(*) FROM visits');

function kolkataToday() {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
}

// ---------------------------------------------------------------- run
async function main() {
  await db.connect();
  const started = new Date().toISOString();

  // ---------------- R02: schema upgrade and P00/P01 baseline
  section('R02', 'Schema upgrade from P01 and baseline');
  const migrations = await q('SELECT "MigrationId", "ProductVersion" FROM "__EFMigrationsHistory" ORDER BY "MigrationId"');
  const ids = migrations.map((m) => m.MigrationId);
  check('Migration history has the P01 migration followed by the P02 visits migration',
        ids.some((m) => m.endsWith('_P01_AccessAndPlaces')) && acceptedHead(ids), ids.join(' -> '));
  const priorPlaces = await count(`SELECT count(*) FROM places WHERE "Name" = 'Lakeside Clinic'`);
  const priorAccounts = await count('SELECT count(*) FROM accounts');
  check('P01 data kept through the upgrade', priorPlaces >= 1 && priorAccounts >= 2, `${priorAccounts} accounts, ${priorPlaces} earlier 'Lakeside Clinic' places`);
  const constraints = (await q(`SELECT conname FROM pg_constraint WHERE conrelid = 'visits'::regclass ORDER BY conname`)).map((r) => r.conname);
  check('visits table has value, location-shape and note checks and same-team foreign keys',
    ['ck_visits_outcome', 'ck_visits_recorded_place_type', 'ck_visits_location_status', 'ck_visits_location_shape', 'ck_visits_note_length']
      .every((c) => constraints.includes(c)) && constraints.filter((c) => c.startsWith('FK_visits_')).length === 2, constraints.join(', '));
  const unique = await one(`SELECT indexdef FROM pg_indexes WHERE tablename = 'visits' AND indexdef ILIKE '%UNIQUE%SubmissionId%'`);
  check('Unique index on team, executive and submission ID', !!unique, unique?.indexdef ?? 'missing');
  const anon = new Client('anonymous');
  const health = await anon.req('GET', '/health');
  const status = await anon.req('GET', '/api/v1/status');
  check('P00 health and status unchanged', health.status === 200 && health.text === 'Healthy' && status.status === 200 && status.body?.status === 'ready');

  // ---------------- fixture
  section('FIX', 'Synthetic fixture');
  const ownerA = new Client('owner A');
  const ownerB = new Client('owner B');
  const sa = await ownerA.signIn(OWNER_A, OWNER_PASSWORD);
  const sb = await ownerB.signIn(OWNER_B, OWNER_PASSWORD);
  if (sa.status !== 200 || sb.status !== 200) {
    console.error(`Owner sign-in failed (A ${sa.status}, B ${sb.status}). If 429, wait one minute after the P01 test.`);
    process.exit(2);
  }
  const A = sa.body;
  const B = sb.body;
  const place = async (owner, name, type) => (await owner.req('POST', '/api/v1/admin/places', { name: `${name} ${RUN}`, type })).body;
  const office = await place(ownerA, 'Hill Road Office', 'office');
  const clinic = await place(ownerA, 'Lakeside Clinic', 'doctor_clinic');
  const store = await place(ownerA, 'Riverfront Medical Store', 'medical_store');
  const closing = await place(ownerA, 'Old Market Clinic', 'doctor_clinic');
  const placeB = await place(ownerB, 'Harbour Pharmacy', 'medical_store');
  const e1 = await provisionExecutive(ownerA, 'Meera');
  const e2 = await provisionExecutive(ownerA, 'Arun');
  const e3 = await provisionExecutive(ownerB, 'Kiran');
  check('Two executives in team A, one in team B, places of all three types',
    [office, clinic, store, closing, placeB].every((p) => p?.id) && A.teamId !== B.teamId,
    `team A ${A.teamId}: Meera, Arun; team B ${B.teamId}: Kiran`);

  // ---------------- A03: capture at all three place types, location success and unavailable
  section('A03', 'Visit capture');
  const receivedFloor = Date.now() - 1000;
  const vOffice = visit(office.id, { outcome: 'met', note: '  Discussed quarterly order.\r\nFollow up next week.  ', location: at(12.9352, 77.6245, 12) });
  const vClinic = visit(clinic.id, { outcome: 'follow_up_needed', location: at(12.9716, 77.5946, 35.25) });
  const vStore = visit(store.id, { outcome: 'contact_unavailable', location: noLocation });
  const rOffice = await e1.client.req('POST', '/api/v1/visits', vOffice);
  const rClinic = await e1.client.req('POST', '/api/v1/visits', vClinic);
  const rStore = await e1.client.req('POST', '/api/v1/visits', vStore);
  samples.createdCaptured = sanitize(rOffice);
  samples.createdUnavailable = sanitize(rStore);
  check('Save at Office, Doctor/Clinic and Medical Store each returns 201',
    [rOffice, rClinic, rStore].every((r) => r.status === 201), [rOffice, rClinic, rStore].map((r) => r.status).join(', '));
  const rowOffice = await visitRow(vOffice.submissionId);
  const rowClinic = await visitRow(vClinic.submissionId);
  const rowStore = await visitRow(vStore.submissionId);
  check('Each stored visit records place name and type at save time',
    rowOffice.RecordedPlaceName === office.name && rowOffice.RecordedPlaceType === 'office' &&
    rowClinic.RecordedPlaceType === 'doctor_clinic' && rowStore.RecordedPlaceType === 'medical_store');
  check('Executive and team come from the session',
    [rowOffice, rowClinic, rowStore].every((r) => r.ExecutiveId === e1.id && r.TeamId === A.teamId));
  check('Captured location stores latitude, longitude and accuracy',
    rowOffice.LocationStatus === 'captured' && rowOffice.Latitude === 12.9352 && rowOffice.Longitude === 77.6245 && rowOffice.AccuracyMetres === 12 &&
    rowClinic.AccuracyMetres === 35.25, `${rowOffice.Latitude}, ${rowOffice.Longitude} ±${rowOffice.AccuracyMetres} m`);
  check('Explicit unavailable save stores null coordinates and accuracy',
    rowStore.LocationStatus === 'unavailable' && rowStore.Latitude === null && rowStore.Longitude === null && rowStore.AccuracyMetres === null);
  check('Device visit time kept; receipt time set by the server',
    rowOffice.VisitedAtUtc.toISOString() === new Date(vOffice.visitedAtUtc).toISOString() &&
    rowOffice.received_ms >= receivedFloor && rowOffice.received_ms <= Date.now() + 1000,
    `visited ${rowOffice.VisitedAtUtc.toISOString()}, received ${rowOffice.received_exact}`);
  check('Note trimmed with line endings normalized; blank note stored as null',
    rowOffice.Note === 'Discussed quarterly order.\nFollow up next week.' && rowClinic.Note === null);
  check('Response is the saved visit without coordinates',
    rOffice.body?.placeName === office.name && rOffice.body?.locationStatus === 'captured' && !('latitude' in (rOffice.body ?? {})));

  const before400 = await totalVisits();
  const bad = {
    missingSubmission: visit(clinic.id, { submissionId: undefined }),
    missingPlace: visit(undefined),
    badOutcome: visit(clinic.id, { outcome: 'visited' }),
    noteTooLong: visit(clinic.id, { note: 'x'.repeat(501) }),
    capturedWithoutCoordinates: visit(clinic.id, { location: { status: 'captured', latitude: null, longitude: 77.5, accuracyMetres: 10 } }),
    unavailableWithCoordinates: visit(clinic.id, { location: { status: 'unavailable', latitude: 12.9, longitude: 77.5, accuracyMetres: 10 } }),
    latitudeOutOfRange: visit(clinic.id, { location: at(91, 77.5, 10) }),
    negativeAccuracy: visit(clinic.id, { location: at(12.9, 77.5, -1) }),
    unknownLocationStatus: visit(clinic.id, { location: { ...noLocation, status: 'denied' } }),
    missingLocation: visit(clinic.id, { location: undefined }),
    futureVisitTime: visit(clinic.id, { visitedAtUtc: new Date(Date.now() + 60 * 60_000).toISOString() }),
    veryOldVisitTime: visit(clinic.id, { visitedAtUtc: new Date(Date.now() - 8 * 24 * 60 * 60_000).toISOString() }),
  };
  const badResults = {};
  for (const [name, body] of Object.entries(bad)) badResults[name] = await e1.client.req('POST', '/api/v1/visits', body);
  check('Invalid input is 400 validation_failed with field errors',
    Object.values(badResults).every((r) => r.status === 400 && code(r) === 'validation_failed' && Object.keys(r.body?.errors ?? {}).length > 0),
    Object.entries(badResults).map(([k, r]) => `${k}=${r.status}:${Object.keys(r.body?.errors ?? {}).join('+')}`).join(' '));
  samples.validationError = sanitize(badResults.capturedWithoutCoordinates);
  const otherTeamPlace = await e1.client.req('POST', '/api/v1/visits', visit(placeB.id));
  const unknownPlace = await e1.client.req('POST', '/api/v1/visits', visit(randomUUID()));
  check('Another team\'s place or an unknown place is 404', otherTeamPlace.status === 404 && unknownPlace.status === 404 && code(otherTeamPlace) === 'not_found',
    `${otherTeamPlace.status}, ${unknownPlace.status}`);
  check('Rejected saves stored nothing', (await totalVisits()) === before400);

  // Recorded name survives a later rename
  await ownerA.req('PUT', `/api/v1/admin/places/${office.id}`, { name: `Hill Road Office Annex ${RUN}`, type: 'office' });
  const afterRename = await e1.client.req('GET', '/api/v1/visits/mine/today');
  check('History keeps the place name recorded at save time after a rename',
    afterRename.body?.items?.find((v) => v.id === rOffice.body.id)?.placeName === office.name);

  // ---------------- A04: retry safety
  section('A04', 'Retry safety');
  // Lost response after commit: the first request is committed, its response is treated as lost,
  // then the client replays the identical payload several times at once.
  const lost = visit(clinic.id, { outcome: 'met', location: at(12.95, 77.6, 22) });
  const first = await e1.client.req('POST', '/api/v1/visits', lost);
  const committed = await visitRow(lost.submissionId);
  const replays = await Promise.all(Array.from({ length: 5 }, () => e1.client.req('POST', '/api/v1/visits', lost)));
  const afterReplay = await visitRow(lost.submissionId);
  samples.replay = sanitize(replays[0]);
  check('First save committed (response then treated as lost)', first.status === 201 && !!committed);
  check('Concurrent identical replays all return 200 with the same visit',
    replays.every((r) => r.status === 200 && r.body?.id === committed.Id), replays.map((r) => r.status).join(', '));
  check('Exactly one stored visit for the submission ID', (await rowCount(lost.submissionId)) === 1);
  check('Receipt time unchanged by replays', afterReplay.received_exact === committed.received_exact, committed.received_exact);

  // Concurrent first writes of a new submission (no earlier commit)
  const racing = visit(store.id, { outcome: 'follow_up_needed' });
  const race = await Promise.all(Array.from({ length: 6 }, () => e1.client.req('POST', '/api/v1/visits', racing)));
  const raceStatuses = race.map((r) => r.status).sort();
  check('Concurrent first saves: one 201, the rest 200, one stored visit',
    raceStatuses.filter((s) => s === 201).length === 1 && raceStatuses.filter((s) => s === 200).length === 5 &&
    new Set(race.map((r) => r.body?.id)).size === 1 && (await rowCount(racing.submissionId)) === 1, raceStatuses.join(', '));

  // Conflicting payload under the same submission ID
  const conflict = await e1.client.req('POST', '/api/v1/visits', { ...lost, outcome: 'contact_unavailable' });
  const conflictLocation = await e1.client.req('POST', '/api/v1/visits', { ...lost, location: noLocation });
  const afterConflict = await visitRow(lost.submissionId);
  samples.conflict = sanitize(conflict);
  check('Changed content under the same submission ID is 409 submission_conflict',
    conflict.status === 409 && code(conflict) === 'submission_conflict' && conflictLocation.status === 409, `${conflict.status}, ${conflictLocation.status}`);
  check('Conflict left the stored visit unchanged',
    afterConflict.Outcome === 'met' && afterConflict.LocationStatus === 'captured' && afterConflict.received_exact === committed.received_exact && (await rowCount(lost.submissionId)) === 1);

  // Same submission ID from a different executive is a separate logical submission
  const otherExecSameId = await e2.client.req('POST', '/api/v1/visits', { ...lost });
  check('Another executive cannot replay or read someone else\'s submission',
    otherExecSameId.status === 201 && otherExecSameId.body?.id !== committed.Id &&
    (await one('SELECT "ExecutiveId" FROM visits WHERE "Id" = $1', [otherExecSameId.body.id])).ExecutiveId === e2.id);

  // Place deactivated after an accepted save
  const beforeClose = visit(closing.id, { outcome: 'met' });
  const acceptedClose = await e1.client.req('POST', '/api/v1/visits', beforeClose);
  const closeRow = await visitRow(beforeClose.submissionId);
  const deact = await ownerA.req('POST', `/api/v1/admin/places/${closing.id}/deactivate`);
  const replayAfterClose = await e1.client.req('POST', '/api/v1/visits', beforeClose);
  const newAfterClose = await e1.client.req('POST', '/api/v1/visits', visit(closing.id));
  samples.placeInactive = sanitize(newAfterClose);
  check('Accepted save replays with 200 after the place is deactivated',
    acceptedClose.status === 201 && deact.status === 204 && replayAfterClose.status === 200 && replayAfterClose.body?.id === closeRow.Id &&
    (await visitRow(beforeClose.submissionId)).received_exact === closeRow.received_exact);
  check('New save to the deactivated place is 409 place_inactive and stores nothing',
    newAfterClose.status === 409 && code(newAfterClose) === 'place_inactive' &&
    (await count('SELECT count(*) FROM visits WHERE "PlaceId" = $1', [closing.id])) === 1, `${newAfterClose.status} ${code(newAfterClose)}`);

  // Executive deactivated: replay denied
  const e2Visit = visit(store.id, { outcome: 'met', visitedAtUtc: minutesAgo(3) });
  const e2Saved = await e2.client.req('POST', '/api/v1/visits', e2Visit);
  // (Arun is deactivated at the very end, after the isolation checks.)

  // ---------------- A05: own current-day history and isolation
  section('A05', 'My Visits isolation');
  // Identity fields in the body are ignored: the visit belongs to the signed-in executive.
  const spoof = visit(clinic.id, { executiveId: e2.id, teamId: B.teamId, accountId: e3.id, outcome: 'met', visitedAtUtc: minutesAgo(2) });
  const spoofSaved = await e1.client.req('POST', '/api/v1/visits', spoof);
  const spoofRow = await visitRow(spoof.submissionId);
  check('Supplied executive or team IDs in the body cannot change ownership',
    spoofSaved.status === 201 && spoofRow.ExecutiveId === e1.id && spoofRow.TeamId === A.teamId);
  const e3Saved = await e3.client.req('POST', '/api/v1/visits', visit(placeB.id, { outcome: 'contact_unavailable', location: noLocation }));
  check('Team B executive saves at a team B place', e3Saved.status === 201);
  const e3AtTeamA = await e3.client.req('POST', '/api/v1/visits', visit(clinic.id));
  check('Team B executive cannot save at a team A place (404)', e3AtTeamA.status === 404);

  // A visit from an earlier day must not appear in today's list.
  const earlier = visit(clinic.id, { visitedAtUtc: new Date(Date.now() - 2 * 24 * 60 * 60_000).toISOString() });
  const earlierSaved = await e1.client.req('POST', '/api/v1/visits', earlier);

  const m1 = await e1.client.req('GET', '/api/v1/visits/mine/today');
  const m2 = await e2.client.req('GET', '/api/v1/visits/mine/today');
  const m3 = await e3.client.req('GET', '/api/v1/visits/mine/today');
  samples.myVisitsToday = sanitize(m1);
  const dbOwn = async (execId) => (await q(
    `SELECT "Id" FROM visits WHERE "ExecutiveId" = $1 AND "VisitedAtUtc" >= $2 AND "VisitedAtUtc" < $3`,
    [execId, new Date(`${kolkataToday()}T00:00:00+05:30`), new Date(new Date(`${kolkataToday()}T00:00:00+05:30`).getTime() + 86_400_000)],
  )).map((r) => r.Id).sort();
  const idsOf = (r) => (r.body?.items ?? []).map((v) => v.id).sort();
  check('Business date and time zone come from the team (Asia/Kolkata)',
    m1.body?.businessDate === kolkataToday() && m1.body?.timeZone === 'Asia/Kolkata', `${m1.body?.businessDate} ${m1.body?.timeZone}`);
  check('Meera sees exactly her own visits for today', JSON.stringify(idsOf(m1)) === JSON.stringify(await dbOwn(e1.id)), `${m1.body?.items?.length} visits`);
  check('Arun (same team) sees exactly his own visits for today', JSON.stringify(idsOf(m2)) === JSON.stringify(await dbOwn(e2.id)) &&
    !idsOf(m2).some((id) => idsOf(m1).includes(id)), `${m2.body?.items?.length} visits`);
  check('Kiran (team B) sees only his own visit', JSON.stringify(idsOf(m3)) === JSON.stringify([e3Saved.body.id]));
  check('Earlier-day visit is saved but not in today\'s list', earlierSaved.status === 201 && !idsOf(m1).includes(earlierSaved.body.id));
  const order = (m1.body?.items ?? []).map((v) => v.visitedAtUtc);
  check('List is newest first', JSON.stringify(order) === JSON.stringify([...order].sort().reverse()));
  check('List items carry no coordinates or identity fields',
    (m1.body?.items ?? []).every((v) => !('latitude' in v) && !('executiveId' in v) && !('teamId' in v)));
  const query = await e1.client.req('GET', `/api/v1/visits/mine/today?executiveId=${e2.id}&teamId=${B.teamId}`);
  check('Query-string identity cannot change scope', JSON.stringify(idsOf(query)) === JSON.stringify(idsOf(m1)));

  const ownerPost = await ownerA.req('POST', '/api/v1/visits', visit(clinic.id));
  const ownerList = await ownerA.req('GET', '/api/v1/visits/mine/today');
  const anonPost = await new Client('anon').req('POST', '/api/v1/visits', visit(clinic.id), { csrf: false });
  const anonList = await new Client('anon').req('GET', '/api/v1/visits/mine/today');
  const noCsrf = await e1.client.req('POST', '/api/v1/visits', visit(clinic.id), { csrf: false });
  check('Owner gets 403 on executive visit routes', ownerPost.status === 403 && ownerList.status === 403 && code(ownerPost) === 'forbidden');
  check('Anonymous gets 401 (or 403 without a request token)', anonList.status === 401 && [401, 403].includes(anonPost.status), `${anonList.status}, ${anonPost.status}`);
  check('Save without a request token is 403', noCsrf.status === 403 && code(noCsrf) === 'request_verification_failed');

  // Database enforces team-safe references even if application code were bypassed.
  let fkBlocked = false;
  try {
    await db.query('BEGIN');
    await db.query(
      `INSERT INTO visits ("Id","TeamId","ExecutiveId","PlaceId","SubmissionId","RequestFingerprint","RecordedPlaceName","RecordedPlaceType","Outcome","VisitedAtUtc","ReceivedAtUtc","LocationStatus")
       VALUES ($1,$2,$3,$4,$5,'x','x','office','met',now(),now(),'unavailable')`,
      [randomUUID(), A.teamId, e1.id, placeB.id, randomUUID()]);
  } catch (error) {
    fkBlocked = error.code === '23503';
  } finally {
    await db.query('ROLLBACK');
  }
  check('Database rejects a visit pointing at another team\'s place', fkBlocked);

  // ---------------- A04 (continued): replay after executive deactivation
  section('A04', 'Replay after executive deactivation');
  const beforeDeactCount = await totalVisits();
  const offArun = await ownerA.req('POST', `/api/v1/admin/executives/${e2.id}/deactivate`);
  const arunReplay = await e2.client.req('POST', '/api/v1/visits', e2Visit);
  const arunNew = await e2.client.req('POST', '/api/v1/visits', visit(store.id));
  const arunList = await e2.client.req('GET', '/api/v1/visits/mine/today');
  samples.replayAfterDeactivation = sanitize(arunReplay);
  check('Replay of an accepted save is denied after deactivation (401)',
        // After the replay is refused the session cookie is cleared, so the next save fails request verification (403) first.
    e2Saved.status === 201 && offArun.status === 204 && arunReplay.status === 401 && [401, 403].includes(arunNew.status) && arunList.status === 401,
    `replay ${arunReplay.status} ${code(arunReplay)}, new ${arunNew.status}, list ${arunList.status}`);
  check('Deactivated executive\'s accepted visit is kept; nothing new stored',
    (await rowCount(e2Visit.submissionId)) === 1 && (await totalVisits()) === beforeDeactCount);

  // ---------------- counts and summary
  const persisted = {
    teamA: await count('SELECT count(*) FROM visits WHERE "TeamId" = $1 AND "PlaceId" = ANY($2)', [A.teamId, [office.id, clinic.id, store.id, closing.id]]),
    teamB: await count('SELECT count(*) FROM visits WHERE "PlaceId" = $1', [placeB.id]),
    meera: await count('SELECT count(*) FROM visits WHERE "ExecutiveId" = $1', [e1.id]),
    arun: await count('SELECT count(*) FROM visits WHERE "ExecutiveId" = $1', [e2.id]),
    kiran: await count('SELECT count(*) FROM visits WHERE "ExecutiveId" = $1', [e3.id]),
    unavailableWithNulls: await count(`SELECT count(*) FROM visits WHERE "ExecutiveId" = ANY($1) AND "LocationStatus" = 'unavailable' AND "Latitude" IS NULL AND "Longitude" IS NULL AND "AccuracyMetres" IS NULL`, [[e1.id, e2.id, e3.id]]),
  };
  section('SUM', 'Persisted rows for this run');
  check('Row counts match the saves accepted in this run',
    persisted.meera === 8 && persisted.arun === 2 && persisted.kiran === 1 && persisted.teamB === 1 && persisted.unavailableWithNulls === 2,
    JSON.stringify(persisted));

  const byCase = {};
  for (const r of results) byCase[r.case] = (byCase[r.case] ?? true) && r.pass;
  console.log('\n=== Summary');
  for (const [id, pass] of Object.entries(byCase)) console.log(`${id}: ${pass ? 'PASS' : 'FAIL'}`);
  const failed = results.filter((r) => !r.pass).length;
  console.log(`${results.length - failed} of ${results.length} checks passed.`);

  writeFileSync('p02-evidence.json', JSON.stringify({
    phase: 'P02', started, finished: new Date().toISOString(), baseUrl: BASE, run: RUN,
    migrations: ids, teams: { A: A.teamId, B: B.teamId },
    executives: { meera: e1.id, arun: e2.id, kiran: e3.id },
    persisted, summary: byCase, results, sampleResponses: samples,
    note: 'Fictional accounts, places and coordinates. Invitation tokens, activation links and passwords are not recorded.',
  }, null, 2));
  console.log('Evidence written to p02-evidence.json');
  await db.end();
  process.exit(failed ? 1 : 0);
}

main().catch(async (error) => {
  console.error('Test run stopped:', error.message);
  try { await db.query('ROLLBACK'); } catch { /* ignore */ }
  try { await db.end(); } catch { /* ignore */ }
  process.exit(2);
});