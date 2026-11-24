// P01 acceptance run: A01, A02 and the API part of R01, against a live API and its PostgreSQL database.
// Evidence goes to p01-evidence.json. Invitation tokens, activation links and passwords are never recorded.

import { createHash, randomUUID } from 'node:crypto';
import { writeFileSync } from 'node:fs';
import pg from 'pg';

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

const results = [];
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

const tokenOf = (activationUrl) => new URL(activationUrl).hash.replace(/^#token=/, '');
const digest = (token) => createHash('sha256').update(token, 'utf8').digest('hex');
const code = (r) => r.body?.code ?? '';
const audits = (target, action) =>
  count('SELECT count(*) FROM access_audit_events WHERE "TargetAccountId" = $1 AND "Action" = $2', [target, action]);
const auditTotal = () => count('SELECT count(*) FROM access_audit_events');
const statusOf = async (id) => (await one('SELECT "Status" FROM accounts WHERE "Id" = $1', [id]))?.Status;

async function anonymousRedeem(token, password) {
  const c = new Client('anonymous');
  return c.req('POST', '/api/v1/activations/redeem', { token, password });
}

async function main() {
  await db.connect();
  const started = new Date().toISOString();

  section('R01', 'P00 regression and migration');
  const anon = new Client('anonymous');
  const health = await anon.req('GET', '/health');
  check('GET /health is 200 Healthy', health.status === 200 && health.text === 'Healthy', `${health.status} ${health.text}`);
  const status = await anon.req('GET', '/api/v1/status');
  check('GET /api/v1/status contract and no-store',
    status.status === 200 && status.body?.service === 'field-visit' && status.body?.status === 'ready' && status.headers.get('cache-control') === 'no-store',
    `${status.status} ${status.text} cache-control=${status.headers.get('cache-control')}`);
  const unknown = await anon.req('GET', '/api/v1/does-not-exist');
  check('Unknown API route is 404', unknown.status === 404, `${unknown.status}`);
  const shell = await anon.req('GET', '/');
  const deepLink = await anon.req('GET', '/setup');
  const servesShell = shell.status === 200 && /<div id="root">/.test(shell.text);
  check('Production host serves the PWA shell and client routes (skip on dev API)',
    servesShell ? deepLink.status === 200 && /<div id="root">/.test(deepLink.text) : true,
    servesShell ? `/ ${shell.status}, /setup ${deepLink.status}` : 'no wwwroot on this host');
  const anonSession = await anon.req('GET', '/api/v1/session');
  check('Anonymous GET /session is 401 with no-store', anonSession.status === 401 && anonSession.headers.get('cache-control') === 'no-store', `${anonSession.status} ${code(anonSession)}`);
  const noToken = await anon.req('POST', '/api/v1/session', { email: OWNER_A, password: OWNER_PASSWORD }, { csrf: false });
  check('Sign-in without request token is rejected 403', noToken.status === 403 && code(noToken) === 'request_verification_failed', `${noToken.status} ${code(noToken)}`);
  const migrations = await q('SELECT "MigrationId", "ProductVersion" FROM "__EFMigrationsHistory" ORDER BY "MigrationId"');
  check('Migration history present', migrations.length > 0, `head ${migrations.at(-1)?.MigrationId} (EF ${migrations.at(-1)?.ProductVersion}), ${migrations.length} applied`);
  const tables = (await q(`SELECT table_name FROM information_schema.tables WHERE table_schema='public' ORDER BY table_name`)).map((r) => r.table_name);
  check('Schema has P01 tables', ['teams', 'accounts', 'activations', 'access_audit_events', 'places'].every((t) => tables.includes(t)), tables.join(', '));

  const ownerA = new Client('owner A');
  const ownerB = new Client('owner B');
  const badOwner = await new Client('x').signIn(OWNER_A, OWNER_PASSWORD + 'x');
  const unknownUser = await new Client('x').signIn(`nobody.${RUN}@example.test`, OWNER_PASSWORD);
  const sa = await ownerA.signIn(OWNER_A, OWNER_PASSWORD);
  const sb = await ownerB.signIn(OWNER_B, OWNER_PASSWORD);
  if (sa.status !== 200 || sb.status !== 200) {
    console.error(`Owner sign-in failed (A ${sa.status}, B ${sb.status}). Bootstrap both owners first.`);
    process.exit(2);
  }
  const A = sa.body;
  const B = sb.body;
  check('Owner sign-in returns account context', A.role === 'owner' && B.role === 'owner' && A.teamId !== B.teamId && A.timeZone === 'Asia/Kolkata',
    `A team ${A.teamId}, B team ${B.teamId}, tz ${A.timeZone}`);
  check('Wrong password and unknown email give the same generic 401',
    badOwner.status === 401 && unknownUser.status === 401 && code(badOwner) === 'invalid_credentials' && code(unknownUser) === 'invalid_credentials',
    `${badOwner.status}/${code(badOwner)} and ${unknownUser.status}/${code(unknownUser)}`);

  section('A01', 'Provision, reissue, redeem, expiry and concurrent redemption');
  const e1Email = `meera.${RUN}@example.test`;
  const created = await ownerA.req('POST', '/api/v1/admin/executives', { displayName: 'Meera (fictional)', email: e1Email });
  const E1 = created.body?.id;
  const t1 = created.body?.activationUrl ? tokenOf(created.body.activationUrl) : '';
  check('Owner provisions executive: 201 pending with one-time link',
    created.status === 201 && created.body.status === 'pending_activation' && t1.length >= 40 && created.headers.get('cache-control') === 'no-store',
    `${created.status} status=${created.body?.status} link=<redacted> cache-control=${created.headers.get('cache-control')}`);
  const provAudit = await one('SELECT "ActorAccountId" AS a, "TeamId" AS t, "OccurredAtUtc" AS occurred FROM access_audit_events WHERE "TargetAccountId"=$1 AND "Action"=$2', [E1, 'executive_provisioned']);
  check('Provisioning audit: actor owner A, team A, server time', provAudit?.a === A.accountId && provAudit?.t === A.teamId && !!provAudit?.occurred, `at ${provAudit?.occurred?.toISOString?.()}`);
  const stored = await q('SELECT "TokenDigest" FROM activations WHERE "AccountId"=$1', [E1]);
  check('Only the token digest is stored', stored.length === 1 && stored[0].TokenDigest === digest(t1) && stored[0].TokenDigest !== t1, 'sha256 digest matches, plain token absent');
  const list = await ownerA.req('GET', '/api/v1/admin/executives');
  check('Executive list exposes no token or link', list.status === 200 && !list.text.includes(t1) && !list.text.includes('activationUrl'), `${list.body?.length} executives listed`);

  const pendingSignIn = await new Client('e1').signIn(e1Email, EXEC_PASSWORD);
  check('Pending executive cannot sign in', pendingSignIn.status === 401 && code(pendingSignIn) === 'invalid_credentials', `${pendingSignIn.status}`);

  const reissued = await ownerA.req('POST', `/api/v1/admin/executives/${E1}/activation`);
  const t2 = reissued.body?.activationUrl ? tokenOf(reissued.body.activationUrl) : '';
  check('Reissue returns a new link', reissued.status === 200 && t2 && t2 !== t1, `${reissued.status}`);
  const old = await one('SELECT "InvalidatedAtUtc" FROM activations WHERE "TokenDigest"=$1', [digest(t1)]);
  check('Reissue invalidates the previous invitation in the same operation', !!old?.InvalidatedAtUtc, `old invalidated at ${old?.InvalidatedAtUtc?.toISOString?.()}`);
  check('Reissue audit recorded once', (await audits(E1, 'invitation_reissued')) === 1);

  const oldRedeem = await anonymousRedeem(t1, EXEC_PASSWORD);
  check('Old link is rejected', oldRedeem.status === 400 && code(oldRedeem) === 'invalid_activation', `${oldRedeem.status} ${code(oldRedeem)}`);
  check('Rejected old link leaves the account pending', (await statusOf(E1)) === 'pending_activation');

  const weak = await anonymousRedeem(t2, 'short');
  const stillOpen = await one('SELECT "ConsumedAtUtc" FROM activations WHERE "TokenDigest"=$1', [digest(t2)]);
  check('Too-short password is a validation error and keeps the link usable', weak.status === 400 && code(weak) === 'validation_failed' && stillOpen.ConsumedAtUtc === null, `${weak.status} ${code(weak)}`);

  const racers = await Promise.all([anonymousRedeem(t2, EXEC_PASSWORD), anonymousRedeem(t2, EXEC_PASSWORD), anonymousRedeem(t2, EXEC_PASSWORD)]);
  const statuses = racers.map((r) => r.status).sort();
  check('Concurrent redemption: exactly one succeeds', statuses.filter((s) => s === 204).length === 1 && statuses.filter((s) => s === 400).length === 2, `statuses ${statuses.join(', ')}`);
  check('Activation audit recorded exactly once', (await audits(E1, 'account_activated')) === 1);
  const actAudit = await one('SELECT "ActorAccountId" AS a, "TeamId" AS t FROM access_audit_events WHERE "TargetAccountId"=$1 AND "Action"=$2', [E1, 'account_activated']);
  check('Activation audit actor and target are the invitee', actAudit?.a === E1 && actAudit?.t === A.teamId);
  check('Account is active after redemption', (await statusOf(E1)) === 'active');
  check('One consumed invitation for the account', (await count('SELECT count(*) FROM activations WHERE "AccountId"=$1 AND "ConsumedAtUtc" IS NOT NULL', [E1])) === 1);
  const again = await anonymousRedeem(t2, EXEC_PASSWORD);
  check('Used link cannot be redeemed again', again.status === 400 && code(again) === 'invalid_activation', `${again.status}`);
  const bogus = await anonymousRedeem('not-a-real-token-' + RUN, EXEC_PASSWORD);
  check('Unknown token gets the same invalid-activation error', bogus.status === 400 && code(bogus) === 'invalid_activation');

  const auditBeforeIneligible = await auditTotal();
  const ineligible = await ownerA.req('POST', `/api/v1/admin/executives/${E1}/activation`);
  check('Reissue for an active account is 409 and changes nothing',
    ineligible.status === 409 && code(ineligible) === 'activation_reissue_ineligible' && (await auditTotal()) === auditBeforeIneligible, `${ineligible.status} ${code(ineligible)}`);

  const e2Email = `arun.${RUN}@example.test`;
  const e2 = await ownerA.req('POST', '/api/v1/admin/executives', { displayName: 'Arun (fictional)', email: e2Email });
  const E2 = e2.body.id;
  const te2 = tokenOf(e2.body.activationUrl);
  await db.query(`UPDATE activations SET "ExpiresAtUtc" = now() - interval '1 minute' WHERE "TokenDigest" = $1`, [digest(te2)]);
  const expired = await anonymousRedeem(te2, EXEC_PASSWORD);
  check('Expired link is rejected and account stays pending', expired.status === 400 && code(expired) === 'invalid_activation' && (await statusOf(E2)) === 'pending_activation', `${expired.status}`);
  const e2Re = await ownerA.req('POST', `/api/v1/admin/executives/${E2}/activation`);
  const e2Redeem = await anonymousRedeem(tokenOf(e2Re.body.activationUrl), EXEC_PASSWORD);
  check('Owner reissue after expiry lets the executive activate', e2Re.status === 200 && e2Redeem.status === 204 && (await statusOf(E2)) === 'active');

  const exec1 = new Client('executive 1');
  const s1 = await exec1.signIn(e1Email, EXEC_PASSWORD);
  check('Activated executive signs in with own team context', s1.status === 200 && s1.body.role === 'executive' && s1.body.teamId === A.teamId && s1.body.accountId === E1, `${s1.status} role=${s1.body?.role}`);

  const lifecycle = await q('SELECT "Action", "ActorAccountId", "TeamId", "OccurredAtUtc" FROM access_audit_events WHERE "TargetAccountId"=$1 ORDER BY "OccurredAtUtc"', [E1]);
  check('E1 audit trail is provisioned, reissued, activated', lifecycle.map((r) => r.Action).join(',') === 'executive_provisioned,invitation_reissued,account_activated',
    lifecycle.map((r) => `${r.Action}@${r.OccurredAtUtc.toISOString()}`).join('; '));

  section('A02', 'Wrong role, wrong team, place scope and deactivation');
  const pClinic = (await ownerA.req('POST', '/api/v1/admin/places', { name: 'Lakeside Clinic', type: 'doctor_clinic' })).body;
  const pOffice = await ownerA.req('POST', '/api/v1/admin/places', { name: '  West Park Office  ', type: 'office' });
  const pStore = (await ownerA.req('POST', '/api/v1/admin/places', { name: 'Riverfront Medical Store', type: 'medical_store' })).body;
  const pB = (await ownerB.req('POST', '/api/v1/admin/places', { name: 'Lakeside Pharmacy', type: 'medical_store' })).body;
  check('Owner creates places (name trimmed, 201, active)', pOffice.status === 201 && pOffice.body.name === 'West Park Office' && pOffice.body.isActive === true && pClinic?.id && pStore?.id && pB?.id);

  const auditBeforeRejected = await auditTotal();
  const placesA = () => count('SELECT count(*) FROM places WHERE "TeamId"=$1', [A.teamId]);
  const placesBefore = await placesA();
  const wr = {
    createPlace: await exec1.req('POST', '/api/v1/admin/places', { name: 'Should Not Exist', type: 'office' }),
    editPlace: await exec1.req('PUT', `/api/v1/admin/places/${pClinic.id}`, { name: 'Renamed by executive', type: 'office' }),
    listExecutives: await exec1.req('GET', '/api/v1/admin/executives'),
    addExecutive: await exec1.req('POST', '/api/v1/admin/executives', { displayName: 'X', email: `x.${RUN}@example.test` }),
    deactivateExecutive: await exec1.req('POST', `/api/v1/admin/executives/${E2}/deactivate`),
    adminPlaces: await exec1.req('GET', '/api/v1/admin/places'),
  };
  check('Executive gets 403 on every owner operation', Object.values(wr).every((r) => r.status === 403 && code(r) === 'forbidden'),
    Object.entries(wr).map(([k, r]) => `${k}=${r.status}`).join(' '));
  check('Wrong-role attempts left state unchanged',
    (await placesA()) === placesBefore && (await statusOf(E2)) === 'active' &&
    (await one('SELECT "Name" FROM places WHERE "Id"=$1', [pClinic.id])).Name === 'Lakeside Clinic' &&
    (await count('SELECT count(*) FROM accounts WHERE "NormalizedEmail"=$1', [`X.${RUN}@EXAMPLE.TEST`.toUpperCase()])) === 0);

  const e3Email = `kiran.${RUN}@example.test`;
  const e3 = await ownerA.req('POST', '/api/v1/admin/executives', { displayName: 'Kiran (fictional)', email: e3Email });
  const E3 = e3.body.id;
  const te3 = tokenOf(e3.body.activationUrl);
  const auditBeforeCross = await auditTotal();
  const wt = {
    editPlace: await ownerB.req('PUT', `/api/v1/admin/places/${pClinic.id}`, { name: 'Taken over', type: 'office' }),
    deactivatePlace: await ownerB.req('POST', `/api/v1/admin/places/${pClinic.id}/deactivate`),
    reissue: await ownerB.req('POST', `/api/v1/admin/executives/${E3}/activation`),
    deactivateExec: await ownerB.req('POST', `/api/v1/admin/executives/${E1}/deactivate`),
  };
  check('Owner B gets 404 for team A record IDs', Object.values(wt).every((r) => r.status === 404 && code(r) === 'not_found'),
    Object.entries(wt).map(([k, r]) => `${k}=${r.status}`).join(' '));
  const clinicNow = await one('SELECT "Name", "Type", "IsActive" FROM places WHERE "Id"=$1', [pClinic.id]);
  check('Cross-team attempts left state and audit unchanged',
    clinicNow.Name === 'Lakeside Clinic' && clinicNow.IsActive && (await statusOf(E1)) === 'active' && (await statusOf(E3)) === 'pending_activation' &&
    (await auditTotal()) === auditBeforeCross &&
    (await count('SELECT count(*) FROM activations WHERE "AccountId"=$1 AND "InvalidatedAtUtc" IS NULL AND "ConsumedAtUtc" IS NULL', [E3])) === 1);
  const bExec = await ownerB.req('GET', '/api/v1/admin/executives');
  const bPlaces = await ownerB.req('GET', '/api/v1/admin/places');
  check('Owner B lists show only team B records',
    bExec.status === 200 && !bExec.body.some((x) => [E1, E2, E3].includes(x.id)) &&
    bPlaces.status === 200 && bPlaces.body.every((p) => p.id !== pClinic.id && p.id !== pStore.id), `B executives ${bExec.body.length}, B places ${bPlaces.body.length}`);

  const lookA = await exec1.req('GET', '/api/v1/places?q=lake');
  const lookB = await ownerB.req('GET', '/api/v1/places?q=Lake');
    // Repeatable on a database that already holds earlier runs: check membership by team, not a fixed count.
  const teamOf = async (ids) => (await q('SELECT DISTINCT "TeamId" FROM places WHERE "Id" = ANY($1)', [ids])).map((r) => r.TeamId);
  const lookATeams = await teamOf(lookA.body?.map((p) => p.id) ?? []);
  const lookBTeams = await teamOf(lookB.body?.map((p) => p.id) ?? []);
  check('Executive place lookup is limited to own team',
    lookA.status === 200 && lookA.body.some((p) => p.id === pClinic.id && p.type === 'doctor_clinic') && !lookA.body.some((p) => p.id === pB.id) &&
    lookATeams.length === 1 && lookATeams[0] === A.teamId, lookA.body?.map((p) => p.name).join(', '));
  check('Owner B lookup sees only team B places',
    lookB.status === 200 && lookB.body.some((p) => p.id === pB.id) && !lookB.body.some((p) => p.id === pClinic.id) &&
    lookBTeams.length === 1 && lookBTeams[0] === B.teamId);
  const wildcard = await exec1.req('GET', '/api/v1/places?q=%25');
  check('Search text is literal (no wildcard injection)', wildcard.status === 200 && wildcard.body.length === 0, `q=% returned ${wildcard.body?.length}`);
  const allA = await exec1.req('GET', '/api/v1/places');
  const names = allA.body.map((p) => p.name);
  check('Lookup is sorted by name', JSON.stringify(names) === JSON.stringify([...names].sort((a, b) => a.localeCompare(b))), names.join(' | '));

  const edit = await ownerA.req('PUT', `/api/v1/admin/places/${pOffice.body.id}`, { name: 'West Park Office Annex', type: 'office' });
  check('Owner edits own place', edit.status === 200 && edit.body.name === 'West Park Office Annex');
  const deact1 = await ownerA.req('POST', `/api/v1/admin/places/${pOffice.body.id}/deactivate`);
  const deact2 = await ownerA.req('POST', `/api/v1/admin/places/${pOffice.body.id}/deactivate`);
  const afterDeact = await exec1.req('GET', '/api/v1/places');
  const adminAfter = await ownerA.req('GET', '/api/v1/admin/places');
  check('Deactivate place is 204 and repeat is 204', deact1.status === 204 && deact2.status === 204);
  check('Deactivated place leaves lookup but stays in owner list',
    !afterDeact.body.some((p) => p.id === pOffice.body.id) && adminAfter.body.some((p) => p.id === pOffice.body.id && p.isActive === false));
  const countBeforeInvalid = await placesA();
  const invalid = [
    await ownerA.req('POST', '/api/v1/admin/places', { name: '   ', type: 'office' }),
    await ownerA.req('POST', '/api/v1/admin/places', { name: 'x'.repeat(121), type: 'office' }),
    await ownerA.req('POST', '/api/v1/admin/places', { name: 'Valid Name', type: 'hospital' }),
  ];
  check('Invalid place input is 400 with field errors and creates nothing',
    invalid.every((r) => r.status === 400 && code(r) === 'validation_failed') && (await placesA()) === countBeforeInvalid,
    invalid.map((r) => Object.keys(r.body?.errors ?? {}).join('+')).join(' / '));
  const dup = await ownerA.req('POST', '/api/v1/admin/executives', { displayName: 'Duplicate', email: e1Email.toUpperCase() });
  check('Duplicate email (case-insensitive) is 409', dup.status === 409 && code(dup) === 'duplicate_account');

  const noCsrf = await ownerA.req('POST', '/api/v1/admin/places', { name: 'No Token Place', type: 'office' }, { csrf: false });
  const foreign = new Client('owner A with B token');
  foreign.cookies = new Map(ownerA.cookies);
  await ownerB.refreshCsrf();
  foreign.csrf = ownerB.csrf;
  const wrongCsrf = await foreign.req('POST', '/api/v1/admin/places', { name: 'Wrong Token Place', type: 'office' });
  check('Mutations without a valid request token are 403',
    noCsrf.status === 403 && wrongCsrf.status === 403 && code(wrongCsrf) === 'request_verification_failed' &&
    (await count(`SELECT count(*) FROM places WHERE "Name" IN ('No Token Place','Wrong Token Place')`)) === 0, `${noCsrf.status}, ${wrongCsrf.status}`);
  const anonAdmin = await new Client('anon').req('GET', '/api/v1/admin/places');
  check('Anonymous admin read is 401', anonAdmin.status === 401);

  check('Rejected actions added no audit events', (await auditTotal()) === auditBeforeRejected + 1,
    `before ${auditBeforeRejected}, after ${await auditTotal()} (includes the accepted E3 provisioning)`);

  const ownerTarget = await ownerA.req('POST', `/api/v1/admin/executives/${A.accountId}/deactivate`);
  check('Executive deactivation route cannot target an owner', ownerTarget.status === 404 && (await statusOf(A.accountId)) === 'active');

  const before = await exec1.req('GET', '/api/v1/places');
  const off1 = await ownerA.req('POST', `/api/v1/admin/executives/${E1}/deactivate`);
  const afterPlaces = await exec1.req('GET', '/api/v1/places');
  const afterSession = await exec1.req('GET', '/api/v1/session');
  const resignIn = await new Client('e1 again').signIn(e1Email, EXEC_PASSWORD);
  check('Signed-in executive has access before deactivation', before.status === 200);
  check('Deactivation ends the existing session', off1.status === 204 && afterPlaces.status === 401 && afterSession.status === 401,
    `deactivate ${off1.status}; then /places ${afterPlaces.status} (${code(afterPlaces)}), /session ${afterSession.status}`);
  check('Deactivated executive cannot sign in again', resignIn.status === 401 && code(resignIn) === 'invalid_credentials');
  const off2 = await ownerA.req('POST', `/api/v1/admin/executives/${E1}/deactivate`);
  check('Repeated deactivation is 204 with no extra audit', off2.status === 204 && (await audits(E1, 'executive_deactivated')) === 1);
  const offAudit = await one('SELECT "ActorAccountId" AS a, "TeamId" AS t FROM access_audit_events WHERE "TargetAccountId"=$1 AND "Action"=$2', [E1, 'executive_deactivated']);
  check('Deactivation audit: actor owner A, team A', offAudit?.a === A.accountId && offAudit?.t === A.teamId);
  const listAfter = await ownerA.req('GET', '/api/v1/admin/executives');
  check('Inactive executive stays listed for history', listAfter.body.some((x) => x.id === E1 && x.status === 'inactive'));

  const off3 = await ownerA.req('POST', `/api/v1/admin/executives/${E3}/deactivate`);
  const e3Redeem = await anonymousRedeem(te3, EXEC_PASSWORD);
  check('Deactivating a pending executive invalidates the invitation',
    off3.status === 204 && e3Redeem.status === 400 && (await statusOf(E3)) === 'inactive', `redeem after deactivation ${e3Redeem.status}`);

  section('A02', 'Sign-in throttling');
  const burst = await Promise.all(Array.from({ length: 30 }, () => new Client('burst').signIn(`burst.${RUN}@example.test`, 'wrong-password')));
  const throttled = burst.filter((r) => r.status === 429 && code(r) === 'too_many_attempts').length;
  check('Rapid sign-in attempts are throttled with 429', throttled > 0, `${throttled} of 30 throttled`);

  const byCase = {};
  for (const r of results) byCase[r.case] = (byCase[r.case] ?? true) && r.pass;
  console.log('\n=== Summary');
  for (const [id, pass] of Object.entries(byCase)) console.log(`${id}: ${pass ? 'PASS' : 'FAIL'}`);
  const failed = results.filter((r) => !r.pass).length;
  console.log(`${results.length - failed} of ${results.length} checks passed.`);

  writeFileSync('p01-evidence.json', JSON.stringify({
    phase: 'P01', started, finished: new Date().toISOString(), baseUrl: BASE, run: RUN,
    migrationHead: migrations.at(-1)?.MigrationId ?? null,
    teams: { A: A.teamId, B: B.teamId }, summary: byCase, results,
    note: 'Fictional accounts. Invitation tokens, activation links and passwords are not recorded.',
  }, null, 2));
  console.log('Evidence written to p01-evidence.json');
  await db.end();
  process.exit(failed ? 1 : 0);
}

main().catch(async (error) => {
  console.error('Test run stopped:', error.message);
  try { await db.end(); } catch { /* ignore */ }
  process.exit(2);
});