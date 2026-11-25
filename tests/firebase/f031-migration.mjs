// P3.1 migration rehearsal (F031-05) and report parity with P03 (F031-06) on identical records.
//
// Prerequisites (see docs/P031_RUNBOOK.md):
//   - P03 PostgreSQL database with the accepted data (PG* variables; default fieldvisit_p01) and the P03 API running
//     on P03_BASE_URL (default http://127.0.0.1:5090) from the accepted build.
//   - Firebase emulators started FRESH (no previous data) on the default ports.
//   - FIELDVISIT_BOOTSTRAP_PASSWORD = the P03 owners' password (it becomes their Firebase password via a controlled reset).
// Run this before f031-acceptance.mjs, which adds new data to the emulators.
//
// Evidence: f031-migration-evidence.json, f031-import-*.json, f031-reconcile.json. No tokens or passwords are recorded.

import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

process.env.FIRESTORE_EMULATOR_HOST ??= '127.0.0.1:8080';
process.env.FIREBASE_AUTH_EMULATOR_HOST ??= '127.0.0.1:9099';
const FIREBASE = (process.env.FV_BASE_URL ?? 'http://127.0.0.1:5000').replace(/\/$/, '');
const P03 = (process.env.P03_BASE_URL ?? 'http://127.0.0.1:5090').replace(/\/$/, '');
const AUTH = `http://${process.env.FIREBASE_AUTH_EMULATOR_HOST}`;
const PASSWORD = process.env.FIELDVISIT_BOOTSTRAP_PASSWORD ?? '';
const OWNER_A = process.env.FV_OWNER_A_EMAIL ?? 'owner.a@example.test';
const OWNER_B = process.env.FV_OWNER_B_EMAIL ?? 'owner.b@example.test';
const TOOL = join(dirname(fileURLToPath(import.meta.url)), '..', '..', 'tools', 'fv-admin.mjs');
if (!PASSWORD) { console.error('Set FIELDVISIT_BOOTSTRAP_PASSWORD (the P03 owners\' password).'); process.exit(2); }

const results = [];
const evidence = {};
let currentCase = '';
const check = (name, pass, detail = '') => { results.push({ case: currentCase, check: name, pass: !!pass, detail }); console.log(`${pass ? 'PASS' : 'FAIL'} ${currentCase} ${name}${detail ? `  (${detail})` : ''}`); };
const section = (id, title) => { currentCase = id; console.log(`\n=== ${id} ${title}`); };

function tool(...args) {
  try {
    const out = execFileSync(process.execPath, [TOOL, ...args, '--emulator'], { encoding: 'utf8', env: process.env, stdio: ['ignore', 'pipe', 'pipe'] });
    return { code: 0, out };
  } catch (error) {
    return { code: error.status ?? 1, out: `${error.stdout ?? ''}${error.stderr ?? ''}` };
  }
}
const readJson = (f) => JSON.parse(readFileSync(f, 'utf8'));

// ---------------------------------------------------------------- clients
class P03Client {
  constructor() { this.cookies = new Map(); this.csrf = null; }
  async req(method, path, body) {
    const headers = { Accept: 'application/json' };
    if (body !== undefined) headers['Content-Type'] = 'application/json';
    if (method !== 'GET') {
      if (!this.csrf) this.csrf = (await this.req('GET', '/api/v1/session/csrf')).body?.requestToken;
      headers['X-CSRF-TOKEN'] = this.csrf;
    }
    if (this.cookies.size) headers.Cookie = [...this.cookies].map(([k, v]) => `${k}=${v}`).join('; ');
    const r = await fetch(P03 + path, { method, headers, body: body === undefined ? undefined : JSON.stringify(body), redirect: 'manual' });
    for (const c of r.headers.getSetCookie()) { const [pair] = c.split(';'); const i = pair.indexOf('='); this.cookies.set(pair.slice(0, i).trim(), pair.slice(i + 1).trim()); }
    const bytes = Buffer.from(await r.arrayBuffer());
    let json = null; try { json = JSON.parse(bytes.toString('utf8')); } catch { /* not JSON */ }
    return { status: r.status, body: json, bytes };
  }
  async signIn(email, password) { this.csrf = null; const r = await this.req('POST', '/api/v1/session', { email, password }); this.csrf = null; return r.status; }
}

class FirebaseClient {
  constructor() { this.token = null; }
  async signIn(email, password) {
    const r = await fetch(`${AUTH}/identitytoolkit.googleapis.com/v1/accounts:signInWithPassword?key=demo-key`,
      { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ email, password, returnSecureToken: true }) });
    this.token = (await r.json()).idToken ?? null;
    return this.token ? (await this.req('GET', '/api/v1/session')).status : 401;
  }
  async req(method, path, body) {
    const headers = { Accept: 'application/json', ...(this.token ? { Authorization: `Bearer ${this.token}` } : {}) };
    if (body !== undefined) headers['Content-Type'] = 'application/json';
    const r = await fetch(FIREBASE + path, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
    const bytes = Buffer.from(await r.arrayBuffer());
    let json = null; try { json = JSON.parse(bytes.toString('utf8')); } catch { /* not JSON */ }
    return { status: r.status, body: json, bytes };
  }
}

const qs = (p) => { const s = new URLSearchParams(Object.entries(p).filter(([, v]) => v !== undefined).map(([k, v]) => [k, String(v)])).toString(); return s ? `?${s}` : ''; };
async function fullReport(client, filter) {
  const pages = [];
  for (let page = 1; ; page++) {
    const r = await client.req('GET', `/api/v1/reports/visits${qs({ ...filter, page, pageSize: 100 })}`);
    pages.push(r.body);
    if (r.status !== 200 || page * 100 >= r.body.totalVisits) return { status: r.status, pages };
  }
}
const firstDiff = (a, b, path = '$') => {
  if (JSON.stringify(a) === JSON.stringify(b)) return null;
  if (typeof a !== 'object' || typeof b !== 'object' || a === null || b === null) return `${path}: ${JSON.stringify(a)?.slice(0, 80)} ≠ ${JSON.stringify(b)?.slice(0, 80)}`;
  for (const k of new Set([...Object.keys(a), ...Object.keys(b)])) { const d = firstDiff(a[k], b[k], `${path}.${k}`); if (d) return d; }
  return `${path}: differs`;
};

// ---------------------------------------------------------------- run
async function main() {
  const started = new Date().toISOString();

  section('F031-05', 'Migration rehearsal');
  const dry = tool('import', '--dry-run', '--report', 'f031-import-dry-run.json');
  const dryReport = readJson('f031-import-dry-run.json');
  const sourceTotals = Object.fromEntries(Object.entries(dryReport.entities).map(([k, v]) => [k, v.source]));
  check('Dry run reads the P03 baseline and writes nothing', dry.code === 0 && dryReport.mode === 'dry-run' && /_P02_Visits$/.test(dryReport.sourceMigrationHead) &&
    Object.values(dryReport.entities).every((e) => e.unchanged === 0 && e.conflict === 0), `source ${JSON.stringify(sourceTotals)}`);
  const first = tool('import', '--report', 'f031-import-first.json');
  const firstReport = readJson('f031-import-first.json');
  check('Import creates every valid record with stable IDs; no conflicts', first.code === 0 && firstReport.conflicts.length === 0 &&
    Object.values(firstReport.entities).every((e) => e.create === e.planned), JSON.stringify(Object.fromEntries(Object.entries(firstReport.entities).map(([k, v]) => [k, v.create]))));
  check('Rejected source rows are reported, not dropped silently', Array.isArray(firstReport.rejects) &&
    Object.values(firstReport.entities).every((e) => e.planned + e.rejected === e.source), `${firstReport.rejects.length} rejected${firstReport.rejects.length ? ': ' + firstReport.rejects.map((r) => `${r.entity} ${r.id} ${r.reason}`).join('; ') : ''}`);
  const rerun = tool('import', '--report', 'f031-import-rerun.json');
  const rerunReport = readJson('f031-import-rerun.json');
  check('Rerun is idempotent: nothing created, everything unchanged, no conflicts', rerun.code === 0 &&
    Object.values(rerunReport.entities).every((e) => e.create === 0 && e.conflict === 0 && e.unchanged === e.planned));
  const rec = tool('reconcile', '--report', 'f031-reconcile.json');
  const recReport = readJson('f031-reconcile.json');
  check('Reconciliation: counts per entity and team match, every document matches field by field', rec.code === 0 && recReport.ok === true,
    JSON.stringify(recReport.entities));
  evidence.import = { sourceMigrationHead: firstReport.sourceMigrationHead, entities: firstReport.entities, perTeam: firstReport.perTeam, rejects: firstReport.rejects, openInvitationsClosed: firstReport.openInvitationsClosed };
  evidence.reconcile = { entities: recReport.entities, perTeam: recReport.perTeam, mismatches: recReport.mismatches };

  for (const email of [OWNER_A, OWNER_B]) {
    const r = tool('set-owner-password', '--email', email);
    check(`Controlled credential reset for imported owner ${email}`, r.code === 0, r.out.trim().split('\n').pop());
  }

  section('F031-06', 'Report parity with P03 on identical records');
  const p03 = new P03Client();
  const fb = new FirebaseClient();
  const s1 = await p03.signIn(OWNER_A, PASSWORD);
  const s2 = await fb.signIn(OWNER_A, PASSWORD);
  if (s1 !== 200 || s2 !== 200) { console.error(`Owner sign-in failed (P03 ${s1}, Firebase ${s2}). Is the P03 API running on ${P03}?`); process.exit(2); }
  const p03Session = (await p03.req('GET', '/api/v1/session')).body;
  const fbSession = (await fb.req('GET', '/api/v1/session')).body;
  check('Same owner account, team and timezone in both systems', JSON.stringify(p03Session) === JSON.stringify(fbSession), fbSession.accountId);

  const month = await fullReport(p03, { from: '2026-11-01', to: '2026-11-30' });
  const someExecutive = month.pages[0].byExecutive.at(-1)?.executiveId;
  const filters = [
    { label: 'Today (team default)' },
    { label: '17 Nov', from: '2026-11-17', to: '2026-11-17' },
    { label: '19–21 Nov', from: '2026-11-19', to: '2026-11-21' },
    { label: '20 Nov (midnight fixture)', from: '2026-11-20', to: '2026-11-20' },
    { label: '23 Nov (P02 visits)', from: '2026-11-23', to: '2026-11-23' },
    { label: 'November', from: '2026-11-01', to: '2026-11-30' },
    { label: 'November, office only', from: '2026-11-01', to: '2026-11-30', placeType: 'office' },
    { label: 'November, doctor/clinic only', from: '2026-11-01', to: '2026-11-30', placeType: 'doctor_clinic' },
    { label: 'November, one executive', from: '2026-11-01', to: '2026-11-30', executiveId: someExecutive },
    { label: 'Empty day', from: '2026-10-01', to: '2026-10-01' },
  ];
  evidence.parity = [];
  for (const { label, ...filter } of filters) {
    const a = await fullReport(p03, filter);
    const b = await fullReport(fb, filter);
    const diff = firstDiff(a.pages, b.pages);
    const csvA = await p03.req('GET', `/api/v1/reports/visits/export${qs(filter)}`);
    const csvB = await fb.req('GET', `/api/v1/reports/visits/export${qs(filter)}`);
    const csvSame = csvA.status === 200 && csvB.status === 200 && Buffer.compare(csvA.bytes, csvB.bytes) === 0;
    const total = a.pages[0]?.totalVisits;
    evidence.parity.push({ label, filter, total, reportIdentical: !diff, csvBytesIdentical: csvSame, csvBytes: csvA.bytes.length });
    check(`${label}: totals, groups, rows and CSV identical`, a.status === 200 && b.status === 200 && !diff && csvSame,
      diff ?? (csvSame ? `${total} visits, CSV ${csvA.bytes.length} bytes identical` : 'CSV bytes differ'));
  }

  const sampleIds = month.pages.flatMap((p) => p.items).filter((_, i) => i % 7 === 0).slice(0, 25).map((i) => i.id);
  let detailSame = 0; let detailDiff = null;
  for (const id of sampleIds) {
    const a = await p03.req('GET', `/api/v1/reports/visits/${id}`);
    const b = await fb.req('GET', `/api/v1/reports/visits/${id}`);
    const d = firstDiff(a.body, b.body);
    if (!d && a.status === 200) detailSame++; else detailDiff ??= `${id} ${d}`;
  }
  check('Owner visit detail identical (coordinates, accuracy, original UTC and receipt times)', detailSame === sampleIds.length, detailDiff ?? `${detailSame} visits compared`);

  const placesA = (await p03.req('GET', '/api/v1/admin/places')).body;
  const placesB = (await fb.req('GET', '/api/v1/admin/places')).body;
  const execA = (await p03.req('GET', '/api/v1/admin/executives')).body.map(({ id, displayName, email, status }) => ({ id, displayName, email, status }));
  const execB = (await fb.req('GET', '/api/v1/admin/executives')).body.map(({ id, displayName, email, status }) => ({ id, displayName, email, status }));
  const sortById = (l) => [...l].sort((x, y) => (x.id < y.id ? -1 : 1));
  check('Owner place list: same places, names, types and states', JSON.stringify(sortById(placesA)) === JSON.stringify(sortById(placesB)), `${placesA.length} places; order ${JSON.stringify(placesA.map((p) => p.id)) === JSON.stringify(placesB.map((p) => p.id)) ? 'identical' : 'differs (collation)'}`);
  check('Owner executive list: same accounts, names, emails and states (incl. inactive)', JSON.stringify(sortById(execA)) === JSON.stringify(sortById(execB)), `${execA.length} executives`);

  const byCase = {};
  for (const r of results) byCase[r.case] = (byCase[r.case] ?? true) && r.pass;
  console.log('\n=== Summary');
  for (const [id, pass] of Object.entries(byCase)) console.log(`${id}: ${pass ? 'PASS' : 'FAIL'}`);
  const failed = results.filter((r) => !r.pass).length;
  console.log(`${results.length - failed} of ${results.length} checks passed.`);
  writeFileSync('f031-migration-evidence.json', JSON.stringify({ phase: 'P3.1', started, finished: new Date().toISOString(), p03: P03, firebase: FIREBASE, ...evidence, summary: byCase, results }, null, 2));
  console.log('Evidence written to f031-migration-evidence.json');
  process.exit(failed ? 1 : 0);
}

main().catch((e) => { console.error('Test run stopped:', e.message); process.exit(2); });