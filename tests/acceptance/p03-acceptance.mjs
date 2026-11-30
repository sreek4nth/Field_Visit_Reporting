// P03 acceptance run: A06 (midnight fixture and reconciliation), A07 (recorded history, inactive executive, full CSV),
// A08 (isolation, wrong role, unavailable location in Today) and the API part of R03.
// Run the P01 and P02 tests first, wait one minute for the sign-in throttle to clear, then run this.
//
// Environment: same as p01-acceptance.mjs
//   FV_BASE_URL, FIELDVISIT_BOOTSTRAP_PASSWORD, FV_OWNER_A_EMAIL, FV_OWNER_B_EMAIL, PG* variables
//
// The historical fixture (19–21 Nov and 17 Nov 2026) is inserted directly into the database because those visit times
// fall outside the API's 7-day acceptance window. Today's visit is saved through the API.
// Evidence is written to p03-evidence.json and p03-sample.csv. Every account, place, note and coordinate is fictional.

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
const CSV_HEADER = 'visit_id,visit_datetime,executive,place,place_type,outcome,note,location_status';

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
const qs = (params) => {
  const p = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) if (v !== undefined && v !== null) p.set(k, String(v));
  const s = p.toString();
  return s ? `?${s}` : '';
};
const report = (client, params = {}) => client.req('GET', `/api/v1/reports/visits${qs(params)}`);
const exportCsv = (client, params = {}) => client.req('GET', `/api/v1/reports/visits/export${qs(params)}`);

async function provisionExecutive(owner, name, { signIn = false } = {}) {
  const email = `${name.toLowerCase()}.${RUN}@example.test`;
  const created = await owner.req('POST', '/api/v1/admin/executives', { displayName: `${name} (fictional)`, email });
  const redeemed = await new Client('anon').req('POST', '/api/v1/activations/redeem', { token: tokenOf(created.body.activationUrl), password: EXEC_PASSWORD });
  let client = null;
  let signInStatus = 200;
  if (signIn) {
    client = new Client(name);
    signInStatus = (await client.signIn(email, EXEC_PASSWORD)).status;
  }
  if (created.status !== 201 || redeemed.status !== 204 || signInStatus !== 200) {
    throw new Error(`Could not set up executive ${name}: create ${created.status}, redeem ${redeemed.status}, sign-in ${signInStatus}. ` +
      'If 429, wait one minute after the earlier tests and run again.');
  }
  return { id: created.body.id, email, name: `${name} (fictional)`, client };
}

/** Synthetic historical visit written straight to the database (see header note). */
async function seedVisit({ teamId, executiveId, place, recordedName, recordedType, outcome = 'met', note = null, at, location = null }) {
  const id = randomUUID();
  const loc = location ?? { status: 'unavailable', latitude: null, longitude: null, accuracyMetres: null };
  await db.query(
    `INSERT INTO visits ("Id","TeamId","ExecutiveId","PlaceId","SubmissionId","RequestFingerprint","RecordedPlaceName","RecordedPlaceType",
                         "Outcome","Note","VisitedAtUtc","ReceivedAtUtc","LocationStatus","Latitude","Longitude","AccuracyMetres")
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$11,$12,$13,$14,$15)`,
    [id, teamId, executiveId, place.id, randomUUID(), `fixture-${RUN}`, recordedName ?? place.name, recordedType ?? place.type,
      outcome, note, new Date(at), loc.status, loc.latitude, loc.longitude, loc.accuracyMetres]);
  return id;
}

/** RFC 4180 parser: returns rows of fields. Handles quotes, doubled quotes, commas and line breaks in fields. */
function parseCsv(text) {
  if (text.charCodeAt(0) === 0xfeff) text = text.slice(1);
  const rows = [];
  let row = [], field = '', quoted = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (quoted) {
      if (c === '"' && text[i + 1] === '"') { field += '"'; i++; }
      else if (c === '"') quoted = false;
      else field += c;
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
const sum = (list) => list.reduce((a, x) => a + x.count, 0);

function kolkataToday() {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
}

async function allPages(client, params) {
  const pages = [];
  let page = 1;
  for (;;) {
    const r = await report(client, { ...params, page, pageSize: 50 });
    pages.push(r);
    if (r.status !== 200 || page * 50 >= r.body.totalVisits) break;
    page++;
  }
  return pages;
}

// ---------------------------------------------------------------- run
async function main() {
  await db.connect();
  const started = new Date().toISOString();

  // ---------------- fixture
  section('FIX', 'Synthetic reporting fixture');
  const migrations = (await q('SELECT "MigrationId" FROM "__EFMigrationsHistory" ORDER BY "MigrationId"')).map((r) => r.MigrationId);
    check('Schema at the accepted P02 migration head (P03 adds no migration; P3.2-RN adds only the key-ring table)', acceptedHead(migrations), migrations.join(' -> '));
  const ownerA = new Client('owner A');
  const ownerB = new Client('owner B');
  const sa = await ownerA.signIn(OWNER_A, OWNER_PASSWORD);
  const sb = await ownerB.signIn(OWNER_B, OWNER_PASSWORD);
  if (sa.status !== 200 || sb.status !== 200) {
    console.error(`Owner sign-in failed (A ${sa.status}, B ${sb.status}). If 429, wait one minute after the earlier tests.`);
    process.exit(2);
  }
  const A = sa.body;
  const B = sb.body;
  const newPlace = async (owner, name, type) => (await owner.req('POST', '/api/v1/admin/places', { name: `${name} ${RUN}`, type })).body;
  const clinic = await newPlace(ownerA, 'Midnight Clinic', 'doctor_clinic');
  const canal = await newPlace(ownerA, 'Canal Street Office', 'office');
  const store = await newPlace(ownerA, 'Today Medical Store', 'medical_store');
  const harbour = await newPlace(ownerB, 'Harbour Office', 'office');
  const devi = await provisionExecutive(ownerA, 'Devi');
  const ravi = await provisionExecutive(ownerA, 'Ravi');
  const nisha = await provisionExecutive(ownerA, 'Nisha', { signIn: true });
  const omar = await provisionExecutive(ownerB, 'Omar');
  check('Fixture: team A executives Devi, Ravi, Nisha; team B executive Omar; places of all types',
    [clinic, canal, store, harbour].every((p) => p?.id) && A.teamId !== B.teamId, `run ${RUN}`);

  // ---------------- A06: Asia/Kolkata midnight boundary
  section('A06', 'Midnight fixture and reconciliation');
  const before = await seedVisit({ teamId: A.teamId, executiveId: devi.id, place: clinic, at: '2026-11-19T18:29:59Z', note: 'A06 before midnight' });
  const middle = await seedVisit({ teamId: A.teamId, executiveId: devi.id, place: clinic, at: '2026-11-19T18:30:00Z', note: 'A06 at midnight',
    location: { status: 'captured', latitude: 12.9716, longitude: 77.5946, accuracyMetres: 14 } });
  const after = await seedVisit({ teamId: A.teamId, executiveId: devi.id, place: clinic, at: '2026-11-20T18:30:00Z', note: 'A06 next midnight' });
  evidence.a06Fixture = {
    timeZone: 'Asia/Kolkata', reportDate: '2026-11-20',
    seeded: { before: { id: before, visitedAtUtc: '2026-11-19T18:29:59Z' }, middle: { id: middle, visitedAtUtc: '2026-11-19T18:30:00Z' }, after: { id: after, visitedAtUtc: '2026-11-20T18:30:00Z' } },
    expected: { '2026-11-19': [before], '2026-11-20': [middle], '2026-11-21': [after] },
  };

  const day20 = await report(ownerA, { from: '2026-11-20', to: '2026-11-20', executiveId: devi.id });
  const csv20 = await exportCsv(ownerA, { from: '2026-11-20', to: '2026-11-20', executiveId: devi.id });
  const rows20 = parseCsv(csv20.text);
  evidence.a06Observed = {
    report: { totalVisits: day20.body?.totalVisits, byDay: day20.body?.byDay, byExecutive: day20.body?.byExecutive, itemIds: day20.body?.items?.map((i) => i.id) },
    csvIds: csvIds(csv20),
  };
  check('20 Nov report contains only the 18:30:00 UTC visit',
    day20.status === 200 && day20.body.totalVisits === 1 && day20.body.items.length === 1 && day20.body.items[0].id === middle,
    `ids ${day20.body?.items?.map((i) => i.id).join(',')}`);
  check('Range echoes the inclusive dates and team timezone', day20.body.from === '2026-11-20' && day20.body.to === '2026-11-20' && day20.body.timeZone === 'Asia/Kolkata');
  check('By day and by executive agree with the total',
    JSON.stringify(day20.body.byDay) === JSON.stringify([{ date: '2026-11-20', count: 1 }]) &&
    day20.body.byExecutive.length === 1 && day20.body.byExecutive[0].executiveId === devi.id && day20.body.byExecutive[0].count === 1 &&
    day20.body.byExecutive[0].executiveName === devi.name);
  check('CSV for the same filters has the header and only the middle visit',
    csv20.status === 200 && rows20[0].join(',') === CSV_HEADER && rows20.length === 2 && rows20[1][0] === middle, `${rows20.length - 1} data row(s)`);
  check('CSV visit time is local ISO 8601 with offset', rows20[1]?.[1] === '2026-11-20T00:00:00+05:30', rows20[1]?.[1]);
  const day19 = await report(ownerA, { from: '2026-11-19', to: '2026-11-19', executiveId: devi.id });
  const day21 = await report(ownerA, { from: '2026-11-21', to: '2026-11-21', executiveId: devi.id });
  check('Neighbouring days hold the other two visits',
    day19.body.items.map((i) => i.id).join() === before && day21.body.items.map((i) => i.id).join() === after);
  const range = await report(ownerA, { from: '2026-11-19', to: '2026-11-21', executiveId: devi.id });
  check('Three-day range groups by local date in ascending order',
    range.body.totalVisits === 3 && JSON.stringify(range.body.byDay) === JSON.stringify([
      { date: '2026-11-19', count: 1 }, { date: '2026-11-20', count: 1 }, { date: '2026-11-21', count: 1 }]) &&
    range.body.items.map((i) => i.id).join() === [after, middle, before].join(), 'newest first');

  // Whole-team reconciliation for 20 Nov (no executive filter): dashboard, groups, pages and CSV agree.
  const teamPages = await allPages(ownerA, { from: '2026-11-20', to: '2026-11-20' });
  const teamTotal = teamPages[0].body.totalVisits;
  const pageIds = teamPages.flatMap((r) => r.body.items.map((i) => i.id));
  const teamCsv = csvIds(await exportCsv(ownerA, { from: '2026-11-20', to: '2026-11-20' }));
  const dbTeam = await count(`SELECT count(*) FROM visits WHERE "TeamId" = $1 AND "VisitedAtUtc" >= '2026-11-19T18:30:00Z' AND "VisitedAtUtc" < '2026-11-20T18:30:00Z'`, [A.teamId]);
  evidence.a06TeamReconciliation = { totalVisits: teamTotal, byDaySum: sum(teamPages[0].body.byDay), byExecutiveSum: sum(teamPages[0].body.byExecutive), pagedRows: pageIds.length, csvRows: teamCsv.length, database: dbTeam };
  check('Team-wide 20 Nov: total = by-day sum = by-executive sum = paged rows = CSV rows = database',
    teamTotal === dbTeam && sum(teamPages[0].body.byDay) === dbTeam && sum(teamPages[0].body.byExecutive) === dbTeam &&
    pageIds.length === dbTeam && new Set(pageIds).size === dbTeam && teamCsv.length === dbTeam &&
    JSON.stringify(teamCsv) === JSON.stringify(pageIds) && pageIds.includes(middle) && !pageIds.includes(before) && !pageIds.includes(after),
    JSON.stringify(evidence.a06TeamReconciliation));

  // ---------------- A07: recorded history, inactive executive, paging and CSV
  section('A07', 'Recorded history, inactive executive and complete CSV');
  const notes = [
    'Plain business note', 'Comma, inside the note', 'Quote "inside" the note', 'Line one\nLine two', '=SUM(1,2)',
    '+91 98765 43210', '-follow up', '@team please check', '\tTabbed start', null,
  ];
  const expectedNote = (n) => (n === null ? '' : /^[=+\-@\t\r]/.test(n) ? `'${n}` : n);
  const seeded = [];
  for (let i = 0; i < 120; i++) {
    const note = notes[i % notes.length];
    const at = new Date(Date.parse('2026-11-17T03:30:00Z') + i * 4 * 60_000).toISOString(); // 09:00–16:56 IST on 17 Nov
    const location = i % 3 === 0
      ? { status: 'unavailable', latitude: null, longitude: null, accuracyMetres: null }
      : { status: 'captured', latitude: 12.931234, longitude: 77.612345, accuracyMetres: 9.5 };
    seeded.push({ id: await seedVisit({ teamId: A.teamId, executiveId: ravi.id, place: canal, outcome: i % 2 ? 'follow_up_needed' : 'met', note, at, location }), note, at });
  }
  const renamed = await ownerA.req('PUT', `/api/v1/admin/places/${canal.id}`, { name: `Canal Street Clinic ${RUN}`, type: 'doctor_clinic' });
  const offRavi = await ownerA.req('POST', `/api/v1/admin/executives/${ravi.id}/deactivate`);
  check('Place renamed and retyped; executive deactivated after the visits', renamed.status === 200 && renamed.body.type === 'doctor_clinic' && offRavi.status === 204);

  const raviFilter = { from: '2026-11-17', to: '2026-11-17', executiveId: ravi.id };
  const pages = await allPages(ownerA, raviFilter);
  const items = pages.flatMap((r) => r.body.items);
  const expectedOrder = [...seeded].sort((a, b) => b.at.localeCompare(a.at)).map((s) => s.id);
  check('Inactive executive\'s 120 visits stay in scope across 3 pages of 50',
    pages.length === 3 && pages[0].body.totalVisits === 120 && pages.map((p) => p.body.items.length).join() === '50,50,20' &&
    pages.every((p) => p.body.page >= 1 && p.body.pageSize === 50), pages.map((p) => `p${p.body.page}:${p.body.items.length}`).join(' '));
  check('Pages are in stable newest-first order with no gaps or repeats', JSON.stringify(items.map((i) => i.id)) === JSON.stringify(expectedOrder));
  check('Rows keep the recorded place name and type after the place edit',
    items.every((i) => i.placeName === canal.name && i.placeType === 'office'), `recorded "${canal.name}" / office, current "${renamed.body.name}" / doctor_clinic`);
  check('By executive includes the inactive executive', pages[0].body.byExecutive.length === 1 && pages[0].body.byExecutive[0].executiveId === ravi.id &&
    pages[0].body.byExecutive[0].count === 120);
  const asOffice = await report(ownerA, { ...raviFilter, placeType: 'office' });
  const asClinic = await report(ownerA, { ...raviFilter, placeType: 'doctor_clinic' });
  check('Place-type filter uses the recorded type', asOffice.body.totalVisits === 120 && asClinic.body.totalVisits === 0,
    `office ${asOffice.body.totalVisits}, doctor_clinic ${asClinic.body.totalVisits}`);
  check('Empty result returns zero, empty groups and no rows',
    asClinic.status === 200 && asClinic.body.byDay.length === 0 && asClinic.body.byExecutive.length === 0 && asClinic.body.items.length === 0);
  check('Page rows carry no coordinates, accuracy or email', items.every((i) => !('latitude' in i) && !('location' in i) && !('email' in i)));

  const fullCsv = await exportCsv(ownerA, { ...raviFilter, page: 3, pageSize: 50 });
  const parsed = parseCsv(fullCsv.text);
  const dataRows = parsed.slice(1);
  const byId = new Map(dataRows.map((r) => [r[0], r]));
  writeFileSync('p03-sample.csv', fullCsv.text.split('\r\n').slice(0, 12).join('\r\n') + '\r\n');
  check('CSV ignores paging and contains all 120 matching rows in report order',
    fullCsv.status === 200 && parsed[0].join(',') === CSV_HEADER && dataRows.length === 120 && JSON.stringify(dataRows.map((r) => r[0])) === JSON.stringify(expectedOrder),
    `${dataRows.length} rows`);
  check('Every CSV row has exactly 8 columns', dataRows.every((r) => r.length === 8));
  check('CSV escapes commas, quotes and line breaks and neutralizes formula prefixes',
    seeded.every((s) => byId.get(s.id)?.[6] === expectedNote(s.note)),
    notes.filter(Boolean).map((n) => JSON.stringify(expectedNote(n))).join(' '));
  check('CSV uses display labels and recorded place values',
    dataRows.every((r) => r[2] === ravi.name && r[3] === canal.name && r[4] === 'Office' && ['Met', 'Follow-up needed'].includes(r[5]) &&
      ['Location captured', 'Location unavailable'].includes(r[7])));
  check('CSV omits coordinates, accuracy and email',
    !fullCsv.text.includes('12.931234') && !fullCsv.text.includes('77.612345') && !fullCsv.text.includes('9.5') && !fullCsv.text.includes('@example.test'));
  check('CSV is a UTF-8 attachment with no-store',
    /^text\/csv/.test(fullCsv.headers.get('content-type') ?? '') && /charset=utf-8/i.test(fullCsv.headers.get('content-type') ?? '') &&
    /attachment/.test(fullCsv.headers.get('content-disposition') ?? '') && fullCsv.headers.get('cache-control') === 'no-store',
    `${fullCsv.headers.get('content-type')}; ${fullCsv.headers.get('content-disposition')}`);
  const emptyCsv = await exportCsv(ownerA, { ...raviFilter, placeType: 'doctor_clinic' });
  check('Empty export contains only the header', parseCsv(emptyCsv.text).length === 1 && parseCsv(emptyCsv.text)[0].join(',') === CSV_HEADER);

  // ---------------- A08: isolation, wrong role and Today visibility
  section('A08', 'Isolation, wrong role and Today');
  const bWithAExec = await report(ownerB, { from: '2026-11-20', to: '2026-11-20', executiveId: devi.id });
  const bDetail = await ownerB.req('GET', `/api/v1/reports/visits/${middle}`);
  const bExport = await exportCsv(ownerB, { from: '2026-11-17', to: '2026-11-21', executiveId: devi.id });
  check('Owner B cannot use a team A executive filter or open a team A visit (404)',
    bWithAExec.status === 404 && bDetail.status === 404 && bExport.status === 404 && code(bDetail) === 'not_found' && !bDetail.text.includes('12.9716'),
    `report ${bWithAExec.status}, detail ${bDetail.status}, export ${bExport.status}`);
  const omarVisit = await seedVisit({ teamId: B.teamId, executiveId: omar.id, place: harbour, at: '2026-11-20T06:00:00Z', note: 'Team B only' });
  const bRange = await allPages(ownerB, { from: '2026-11-17', to: '2026-11-21' });
  const bIds = bRange.flatMap((r) => r.body.items.map((i) => i.id));
  const bCsvIds = csvIds(await exportCsv(ownerB, { from: '2026-11-17', to: '2026-11-21' }));
  const foreign = bIds.length ? await count('SELECT count(*) FROM visits WHERE "Id" = ANY($1) AND "TeamId" <> $2', [[...bIds, ...bCsvIds], B.teamId]) : 0;
  check('Owner B report and CSV contain only team B visits', bIds.includes(omarVisit) && bCsvIds.includes(omarVisit) && foreign === 0 &&
    !bIds.includes(middle) && !bCsvIds.includes(middle), `${bIds.length} rows, ${foreign} from other teams`);
  const aRange = await report(ownerA, { from: '2026-11-20', to: '2026-11-20', executiveId: devi.id });
  check('Team A report never shows the team B visit', !aRange.body.items.some((i) => i.id === omarVisit));

  const wrongRole = {
    report: await report(nisha.client),
    export: await exportCsv(nisha.client),
    detail: await nisha.client.req('GET', `/api/v1/reports/visits/${middle}`),
  };
  check('Executive gets 403 on report, export and detail', Object.values(wrongRole).every((r) => r.status === 403 && code(r) === 'forbidden'),
    Object.entries(wrongRole).map(([k, r]) => `${k}=${r.status}`).join(' '));
  const anon = new Client('anonymous');
  const anonRoutes = [await report(anon), await exportCsv(anon), await anon.req('GET', `/api/v1/reports/visits/${middle}`)];
  check('Anonymous gets 401 on report, export and detail', anonRoutes.every((r) => r.status === 401));

  const detail = await ownerA.req('GET', `/api/v1/reports/visits/${middle}`);
  check('Authorized detail shows receipt time, coordinates and accuracy',
    detail.status === 200 && detail.body.location?.status === 'captured' && detail.body.location.latitude === 12.9716 &&
    detail.body.location.longitude === 77.5946 && detail.body.location.accuracyMetres === 14 && !!detail.body.receivedAtUtc &&
    detail.body.executiveName === devi.name && detail.headers.get('cache-control') === 'no-store');
  const unknown = await ownerA.req('GET', `/api/v1/reports/visits/${randomUUID()}`);
  check('Unknown visit ID is 404', unknown.status === 404);

  // Unavailable-location visit saved through the API while Today is open.
  const todayBefore = await report(ownerA);
  const visitedAt = new Date(Date.now() - 30_000).toISOString();
  const save = await nisha.client.req('POST', '/api/v1/visits', {
    submissionId: randomUUID(), placeId: store.id, outcome: 'contact_unavailable', note: null, visitedAtUtc: visitedAt,
    location: { status: 'unavailable', latitude: null, longitude: null, accuracyMetres: null },
  });
  const confirmedAt = Date.now();
  let visibleAfterMs = null;
  let todayAfter = null;
  while (Date.now() - confirmedAt < 30_000) {
    todayAfter = await report(ownerA, { executiveId: nisha.id });
    if (todayAfter.body?.items?.some((i) => i.id === save.body?.id)) { visibleAfterMs = Date.now() - confirmedAt; break; }
    await new Promise((r) => setTimeout(r, 500));
  }
  const todayAll = await report(ownerA);
  const unavailableDetail = await ownerA.req('GET', `/api/v1/reports/visits/${save.body?.id}`);
  evidence.a08Today = { businessDate: todayAll.body?.from, totalBefore: todayBefore.body?.totalVisits, totalAfter: todayAll.body?.totalVisits, visitId: save.body?.id, serverVisibilityMs: visibleAfterMs };
  check('Unavailable-location visit is saved and visible in the owner Today report',
    save.status === 201 && visibleAfterMs !== null && todayAll.body.from === kolkataToday() &&
    todayAll.body.totalVisits === todayBefore.body.totalVisits + 1, `visible ${visibleAfterMs} ms after server confirmation; Today total ${todayBefore.body.totalVisits} -> ${todayAll.body.totalVisits}`);
  check('It is counted under the executive and shown as unavailable with null location',
    todayAfter.body.byExecutive.some((e) => e.executiveId === nisha.id && e.count === 1) &&
    todayAfter.body.items[0].locationStatus === 'unavailable' &&
    unavailableDetail.body.location.latitude === null && unavailableDetail.body.location.longitude === null && unavailableDetail.body.location.accuracyMetres === null);

  // Input validation
  const invalid = {
    fromOnly: await report(ownerA, { from: '2026-11-20' }),
    badDate: await report(ownerA, { from: '2026-13-01', to: '2026-13-01' }),
    reversed: await report(ownerA, { from: '2026-11-21', to: '2026-11-20' }),
    tooLong: await report(ownerA, { from: '2025-01-01', to: '2026-11-20' }),
    badType: await report(ownerA, { placeType: 'hospital' }),
    badExecutive: await report(ownerA, { executiveId: 'not-a-guid' }),
    pageZero: await report(ownerA, { page: 0 }),
    pageSize101: await report(ownerA, { pageSize: 101 }),
    pageSizeText: await report(ownerA, { pageSize: 'all' }),
    exportBadRange: await exportCsv(ownerA, { from: '2026-11-21', to: '2026-11-20' }),
  };
  check('Invalid filters and paging are 400 validation_failed with field errors',
    Object.values(invalid).every((r) => r.status === 400 && code(r) === 'validation_failed' && Object.keys(r.body?.errors ?? {}).length > 0),
    Object.entries(invalid).map(([k, r]) => `${k}=${r.status}:${Object.keys(r.body?.errors ?? {}).join('+')}`).join(' '));
  const unknownExec = await report(ownerA, { executiveId: randomUUID() });
  check('Unknown executive filter is 404', unknownExec.status === 404);
  check('Report responses are no-store', todayAll.headers.get('cache-control') === 'no-store');

  // ---------------- R03: earlier records remain available
  section('R03', 'Earlier records and reconciliation');
  const month = await report(ownerA, { from: '2026-11-01', to: '2026-11-30', pageSize: 1 });
  const monthDb = await count(`SELECT count(*) FROM visits WHERE "TeamId" = $1 AND "VisitedAtUtc" >= '2026-10-31T18:30:00Z' AND "VisitedAtUtc" < '2026-11-30T18:30:00Z'`, [A.teamId]);
  const p02Visits = await count(`SELECT count(*) FROM visits WHERE "TeamId" = $1 AND "RequestFingerprint" NOT LIKE 'fixture-%'`, [A.teamId]);
  check('All of November for team A reconciles with the database, including P02 visits',
    month.body.totalVisits === monthDb && sum(month.body.byDay) === monthDb && sum(month.body.byExecutive) === monthDb && p02Visits > 0,
    `report ${month.body.totalVisits}, database ${monthDb}, saved through the API ${p02Visits}`);
    // P3.2-RN: the P02 run day is read from the data (first receipt of a visit saved through the API, team time zone)
  // instead of the fixed 2026-11-23, so the check also holds on a fresh database. On the P03 baseline it is 23 Nov.
  const p02DayRow = await q(`SELECT to_char(min("ReceivedAtUtc") AT TIME ZONE 'Asia/Kolkata', 'YYYY-MM-DD') AS day FROM visits WHERE "TeamId" = $1 AND "RequestFingerprint" NOT LIKE 'fixture-%'`, [A.teamId]);
  const p02DayDate = p02DayRow[0]?.day ?? '2026-11-23';
  const p02Day = await report(ownerA, { from: p02DayDate, to: p02DayDate });
  check(`P02 visits (${p02DayDate}) are in the owner report with recorded names`, p02Day.body.totalVisits > 0 && p02Day.body.items.every((i) => i.placeName && i.executiveName),
    `${p02Day.body.totalVisits} visits on ${p02DayDate}`);
  const health = await anon.req('GET', '/health');
  check('P00 health unchanged', health.status === 200 && health.text === 'Healthy');

  // ---------------- summary
  const byCase = {};
  for (const r of results) byCase[r.case] = (byCase[r.case] ?? true) && r.pass;
  console.log('\n=== Summary');
  for (const [id, pass] of Object.entries(byCase)) console.log(`${id}: ${pass ? 'PASS' : 'FAIL'}`);
  const failed = results.filter((r) => !r.pass).length;
  console.log(`${results.length - failed} of ${results.length} checks passed.`);

  writeFileSync('p03-evidence.json', JSON.stringify({
    phase: 'P03', started, finished: new Date().toISOString(), baseUrl: BASE, run: RUN,
    migrations, teams: { A: A.teamId, B: B.teamId },
    executives: { devi: devi.id, raviInactive: ravi.id, nisha: nisha.id, omarTeamB: omar.id },
    ...evidence, summary: byCase, results,
    note: 'Fictional accounts, places, notes and coordinates. Historical fixture inserted directly; today\'s visit saved through the API. No tokens or passwords recorded. p03-sample.csv holds the first CSV rows.',
  }, null, 2));
  console.log('Evidence written to p03-evidence.json and p03-sample.csv');
  await db.end();
  process.exit(failed ? 1 : 0);
}

main().catch(async (error) => {
  console.error('Test run stopped:', error.message);
  try { await db.end(); } catch { /* ignore */ }
  process.exit(2);
});