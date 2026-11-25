#!/usr/bin/env node
// Field Visit operator tool (P3.1). Admin SDK only; never shipped to the PWA.
//
//   node fv-admin.mjs <command> (--emulator | --project <id>) [options]
//
// Commands
//   bootstrap-owner     --team-name "…" --time-zone Asia/Kolkata --display-name "…" --email …
//                       Creates a team and its first owner. Password from FIELDVISIT_BOOTSTRAP_PASSWORD.
//   set-owner-password  --email …
//                       Controlled credential reset for an owner (also completes an interrupted bootstrap and
//                       gives imported owners a Firebase credential). Password from FIELDVISIT_BOOTSTRAP_PASSWORD.
//   import              [--dry-run] [--report <file>]
//                       Copies the P03 PostgreSQL data (PG* variables) into Firestore with stable IDs.
//                       Re-runnable: identical documents are left alone, differing ones are reported as conflicts.
//   reconcile           [--report <file>]
//                       Compares PostgreSQL and Firestore entity by entity, per team, field by field.
//
// --emulator targets the Emulator Suite (project demo-field-visit, Auth 127.0.0.1:9099, Firestore 127.0.0.1:8080).
// --project <id> targets a real Firebase project using Application Default Credentials (P3.2).

import { randomUUID } from 'node:crypto';
import { writeFileSync } from 'node:fs';

const args = process.argv.slice(2);
const command = args[0];
const flag = (name) => args.includes(`--${name}`);
const option = (name) => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 && i + 1 < args.length ? args[i + 1] : undefined;
};

if (!command || command.startsWith('--')) usage();
const emulator = flag('emulator');
const projectId = emulator ? 'demo-field-visit' : option('project');
if (!projectId) usage('Choose --emulator or --project <id>.');
if (emulator) {
  process.env.FIRESTORE_EMULATOR_HOST ??= '127.0.0.1:8080';
  process.env.FIREBASE_AUTH_EMULATOR_HOST ??= '127.0.0.1:9099';
} else if (process.env.FIRESTORE_EMULATOR_HOST || process.env.FIREBASE_AUTH_EMULATOR_HOST) {
  usage('Emulator variables are set but --project was given. Unset FIRESTORE_EMULATOR_HOST and FIREBASE_AUTH_EMULATOR_HOST first.');
}
process.env.GCLOUD_PROJECT = projectId;

const { initializeApp } = await import('firebase-admin/app');
const { getAuth } = await import('firebase-admin/auth');
const { getFirestore, Timestamp } = await import('firebase-admin/firestore');
initializeApp({ projectId });
const db = getFirestore();
db.settings({ ignoreUndefinedProperties: true });
const auth = getAuth();

const ROLES = ['owner', 'executive'];
const STATUSES = ['pending_activation', 'active', 'inactive'];
const PLACE_TYPES = ['office', 'doctor_clinic', 'medical_store'];
const OUTCOMES = ['met', 'contact_unavailable', 'follow_up_needed'];
const ACTIONS = ['owner_provisioned', 'executive_provisioned', 'invitation_reissued', 'account_activated', 'executive_deactivated', 'account_reactivated'];

function usage(message) {
  if (message) console.error(`error: ${message}`);
  console.error('Usage: node fv-admin.mjs <bootstrap-owner|set-owner-password|import|reconcile> (--emulator | --project <id>) [options]');
  process.exit(2);
}

// ------------------------------------------------------------------ shared helpers

function uuidv7() {
  const b = Buffer.from(randomUUID().replaceAll('-', ''), 'hex');
  const ms = BigInt(Date.now());
  for (let i = 0; i < 6; i++) b[i] = Number((ms >> BigInt(8 * (5 - i))) & 0xffn);
  b[6] = (b[6] & 0x0f) | 0x70;
  b[8] = (b[8] & 0x3f) | 0x80;
  const h = b.toString('hex');
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
}

const emailKeyId = (emailKey) => encodeURIComponent(emailKey);
const isEmail = (v) => v.length > 0 && v.length <= 254 && !/\s/.test(v) && /^[^@"(),:;<>[\]\\]+@[^@"(),:;<>[\]\\]+$/.test(v);

function password() {
  const value = process.env.FIELDVISIT_BOOTSTRAP_PASSWORD ?? '';
  if (value.length < 10 || value.length > 128) throw new Error('Set FIELDVISIT_BOOTSTRAP_PASSWORD to a password of 10-128 characters.');
  return value;
}

/** Firestore Timestamp from PostgreSQL microseconds since epoch (string/BigInt), keeping full precision. */
function tsFromMicros(micros) {
  if (micros === null || micros === undefined) return null;
  const n = BigInt(micros);
  let seconds = n / 1_000_000n;
  let rem = n % 1_000_000n;
  if (rem < 0n) { rem += 1_000_000n; seconds -= 1n; }
  return new Timestamp(Number(seconds), Number(rem) * 1000);
}

/** Canonical comparable form: Timestamps become "seconds.nanos", keys sorted. */
function canonical(value) {
  if (value === null || value === undefined) return null;
  if (value instanceof Timestamp) return `ts:${value.seconds}.${String(value.nanoseconds).padStart(9, '0')}`;
  if (Array.isArray(value)) return value.map(canonical);
  if (typeof value === 'object') {
    return Object.fromEntries(Object.keys(value).sort().map((k) => [k, canonical(value[k])]));
  }
  return value;
}
const same = (a, b) => JSON.stringify(canonical(a)) === JSON.stringify(canonical(b));

async function ensureAuthUser(uid, email, displayName, pass) {
  try {
    await auth.updateUser(uid, { email, password: pass, displayName, disabled: false });
  } catch (error) {
    if (error.code !== 'auth/user-not-found') throw error;
    await auth.createUser({ uid, email, password: pass, displayName, emailVerified: true });
  }
}

// ------------------------------------------------------------------ owner commands

async function bootstrapOwner() {
  const teamName = (option('team-name') ?? '').trim();
  const timeZone = (option('time-zone') ?? 'Asia/Kolkata').trim();
  const displayName = (option('display-name') ?? '').trim();
  const email = (option('email') ?? '').trim();
  const problems = [];
  if (teamName.length === 0 || teamName.length > 120) problems.push('--team-name is required (up to 120 characters).');
  try { new Intl.DateTimeFormat('en-US', { timeZone }); } catch { problems.push(`--time-zone '${timeZone}' is not a known IANA time zone.`); }
  if (displayName.length === 0 || displayName.length > 100) problems.push('--display-name is required.');
  if (!isEmail(email)) problems.push('--email must be a valid email address.');
  let pass = '';
  try { pass = password(); } catch (e) { problems.push(e.message); }
  if (problems.length) throw new Error(problems.join(' '));

  const teamId = uuidv7();
  const ownerId = uuidv7();
  const emailKey = email.toUpperCase();
  await db.runTransaction(async (tx) => {
    if ((await tx.get(db.collection('accountEmails').doc(emailKeyId(emailKey)))).exists) throw new Error('An account with this email already exists.');
    const now = Timestamp.now();
    tx.create(db.collection('teams').doc(teamId), { name: teamName, timeZone, createdAtUtc: now });
    tx.create(db.collection('accountEmails').doc(emailKeyId(emailKey)), { accountId: ownerId });
    tx.create(db.collection('accounts').doc(ownerId), {
      teamId, role: 'owner', status: 'active', displayName, email, emailKey,
      createdAtUtc: now, activatedAtUtc: now, deactivatedAtUtc: null, authUid: null, openInvitationExpiresAtUtc: null,
    });
    tx.create(db.collection('auditEvents').doc(uuidv7()), {
      teamId, actorAccountId: ownerId, targetAccountId: ownerId, action: 'owner_provisioned', occurredAtUtc: now,
    });
  });
  // Access starts only when the credential exists and authUid is recorded.
  await ensureAuthUser(ownerId, email, displayName, pass);
  await db.collection('accounts').doc(ownerId).update({ authUid: ownerId });
  console.log(`Created team '${teamName}' (${teamId}, ${timeZone}) with owner ${email} (${ownerId}).`);
}

async function setOwnerPassword() {
  const email = (option('email') ?? '').trim();
  if (!isEmail(email)) throw new Error('--email must be a valid email address.');
  const pass = password();
  const key = await db.collection('accountEmails').doc(emailKeyId(email.toUpperCase())).get();
  if (!key.exists) throw new Error('No account with this email.');
  const ref = db.collection('accounts').doc(key.get('accountId'));
  const account = (await ref.get()).data();
  if (!account || account.role !== 'owner') throw new Error('This command is only for owner accounts.');
  if (account.status !== 'active') throw new Error('The owner account is not active.');
  await ensureAuthUser(ref.id, account.email, account.displayName, pass);
  await ref.update({ authUid: ref.id });
  console.log(`Credential set for owner ${account.email} (${ref.id}).`);
}

// ------------------------------------------------------------------ PostgreSQL source

async function readPostgres() {
  const { default: pg } = await import('pg');
  const client = new pg.Client({
    host: process.env.PGHOST ?? 'localhost', port: Number(process.env.PGPORT ?? 5432),
    user: process.env.PGUSER ?? 'postgres', password: process.env.PGPASSWORD, database: process.env.PGDATABASE ?? 'fieldvisit_p01',
  });
  await client.connect();
  const us = (col) => `(extract(epoch from "${col}") * 1000000)::bigint::text AS "${col}"`;
  const q = async (sql) => (await client.query(sql)).rows;
  try {
    const head = await q('SELECT "MigrationId" FROM "__EFMigrationsHistory" ORDER BY "MigrationId" DESC LIMIT 1');
    return {
      migrationHead: head[0]?.MigrationId ?? null,
      teams: await q(`SELECT "Id","Name","TimeZone",${us('CreatedAtUtc')} FROM teams ORDER BY "Id"`),
      accounts: await q(`SELECT "Id","TeamId","DisplayName","Role","Status","Email","NormalizedEmail",${us('CreatedAtUtc')},${us('ActivatedAtUtc')},${us('DeactivatedAtUtc')} FROM accounts ORDER BY "Id"`),
      activations: await q(`SELECT "Id","TeamId","AccountId","TokenDigest",${us('CreatedAtUtc')},${us('ExpiresAtUtc')},${us('ConsumedAtUtc')},${us('InvalidatedAtUtc')} FROM activations ORDER BY "Id"`),
      audit: await q(`SELECT "Id","TeamId","ActorAccountId","TargetAccountId","Action",${us('OccurredAtUtc')} FROM access_audit_events ORDER BY "Id"`),
      places: await q(`SELECT "Id","TeamId","Name","Type","IsActive",${us('CreatedAtUtc')},${us('UpdatedAtUtc')} FROM places ORDER BY "Id"`),
      visits: await q(`SELECT "Id","TeamId","ExecutiveId","PlaceId","SubmissionId","RequestFingerprint","RecordedPlaceName","RecordedPlaceType","Outcome","Note",
                        ${us('VisitedAtUtc')},${us('ReceivedAtUtc')},"LocationStatus","Latitude","Longitude","AccuracyMetres" FROM visits ORDER BY "Id"`),
    };
  } finally {
    await client.end();
  }
}

/**
 * Maps PostgreSQL rows to Firestore documents. Returns planned documents grouped by entity plus rejects.
 * `importedAt` is used only to close invitations that were still open (their links point at the old host).
 */
function plan(src, importedAt) {
  const docs = { teams: [], accounts: [], accountEmails: [], activations: [], auditEvents: [], places: [], visits: [], visitSubmissions: [] };
  const rejects = [];
  const reject = (entity, id, teamId, reason) => rejects.push({ entity, id, teamId, reason });
  const teams = new Set(src.teams.map((t) => t.Id));
  const accountTeam = new Map(src.accounts.map((a) => [a.Id, a.TeamId]));
  const accountRole = new Map(src.accounts.map((a) => [a.Id, a.Role]));
  const placeTeam = new Map(src.places.map((p) => [p.Id, p.TeamId]));
  const openInvitationClosed = new Set();

  for (const t of src.teams) {
    let tzOk = true;
    try { new Intl.DateTimeFormat('en-US', { timeZone: t.TimeZone }); } catch { tzOk = false; }
    if (!tzOk) { reject('teams', t.Id, t.Id, `unknown time zone ${t.TimeZone}`); continue; }
    docs.teams.push({ id: t.Id, teamId: t.Id, data: { name: t.Name, timeZone: t.TimeZone, createdAtUtc: tsFromMicros(t.CreatedAtUtc) } });
  }

  const seenEmail = new Map();
  for (const a of src.accounts) {
    if (!teams.has(a.TeamId)) { reject('accounts', a.Id, a.TeamId, 'team missing'); continue; }
    if (!ROLES.includes(a.Role)) { reject('accounts', a.Id, a.TeamId, `invalid role ${a.Role}`); continue; }
    if (!STATUSES.includes(a.Status)) { reject('accounts', a.Id, a.TeamId, `invalid status ${a.Status}`); continue; }
    const emailKey = (a.NormalizedEmail ?? a.Email ?? '').toUpperCase();
    if (!a.Email || !emailKey) { reject('accounts', a.Id, a.TeamId, 'email missing'); continue; }
    if (seenEmail.has(emailKey)) { reject('accounts', a.Id, a.TeamId, `duplicate email of ${seenEmail.get(emailKey)}`); continue; }
    seenEmail.set(emailKey, a.Id);
    docs.accounts.push({ id: a.Id, teamId: a.TeamId, data: {
      teamId: a.TeamId, role: a.Role, status: a.Status, displayName: a.DisplayName, email: a.Email, emailKey,
      createdAtUtc: tsFromMicros(a.CreatedAtUtc), activatedAtUtc: tsFromMicros(a.ActivatedAtUtc), deactivatedAtUtc: tsFromMicros(a.DeactivatedAtUtc),
      authUid: null, openInvitationExpiresAtUtc: null,
    } });
    docs.accountEmails.push({ id: emailKeyId(emailKey), teamId: a.TeamId, data: { accountId: a.Id } });
  }
  const importedAccounts = new Set(docs.accounts.map((d) => d.id));

  for (const x of src.activations) {
    if (!importedAccounts.has(x.AccountId) || accountTeam.get(x.AccountId) !== x.TeamId) { reject('activations', x.Id, x.TeamId, 'account missing or in another team'); continue; }
    const open = x.ConsumedAtUtc === null && x.InvalidatedAtUtc === null;
    if (open) openInvitationClosed.add(x.Id);
    docs.activations.push({ id: x.TokenDigest, teamId: x.TeamId, data: {
      id: x.Id, teamId: x.TeamId, accountId: x.AccountId, createdAtUtc: tsFromMicros(x.CreatedAtUtc), expiresAtUtc: tsFromMicros(x.ExpiresAtUtc),
      consumedAtUtc: tsFromMicros(x.ConsumedAtUtc),
      // Links issued by P03 point at the old host; owners send a new link from Setup.
      invalidatedAtUtc: open ? importedAt : tsFromMicros(x.InvalidatedAtUtc),
      ...(open ? { invalidatedReason: 'migration' } : {}),
      claim: null,
    } });
  }

  for (const e of src.audit) {
    if (!teams.has(e.TeamId)) { reject('auditEvents', e.Id, e.TeamId, 'team missing'); continue; }
    if (!ACTIONS.includes(e.Action)) { reject('auditEvents', e.Id, e.TeamId, `invalid action ${e.Action}`); continue; }
    if (accountTeam.get(e.ActorAccountId) !== e.TeamId || accountTeam.get(e.TargetAccountId) !== e.TeamId) {
      reject('auditEvents', e.Id, e.TeamId, 'actor or target outside the team'); continue;
    }
    docs.auditEvents.push({ id: e.Id, teamId: e.TeamId, data: {
      teamId: e.TeamId, actorAccountId: e.ActorAccountId, targetAccountId: e.TargetAccountId, action: e.Action, occurredAtUtc: tsFromMicros(e.OccurredAtUtc),
    } });
  }

  for (const p of src.places) {
    if (!teams.has(p.TeamId)) { reject('places', p.Id, p.TeamId, 'team missing'); continue; }
    if (!PLACE_TYPES.includes(p.Type)) { reject('places', p.Id, p.TeamId, `invalid type ${p.Type}`); continue; }
    if (!p.Name || p.Name.length > 120) { reject('places', p.Id, p.TeamId, 'invalid name'); continue; }
    docs.places.push({ id: p.Id, teamId: p.TeamId, data: {
      teamId: p.TeamId, name: p.Name, type: p.Type, isActive: p.IsActive, createdAtUtc: tsFromMicros(p.CreatedAtUtc), updatedAtUtc: tsFromMicros(p.UpdatedAtUtc),
    } });
  }
  const importedPlaces = new Set(docs.places.map((d) => d.id));

  const seenSubmission = new Set();
  for (const v of src.visits) {
    const why =
      !teams.has(v.TeamId) ? 'team missing'
      : accountTeam.get(v.ExecutiveId) !== v.TeamId || !importedAccounts.has(v.ExecutiveId) ? 'executive missing or in another team'
      : accountRole.get(v.ExecutiveId) !== 'executive' ? 'visit owner is not an executive'
      : placeTeam.get(v.PlaceId) !== v.TeamId || !importedPlaces.has(v.PlaceId) ? 'place missing or in another team'
      : !OUTCOMES.includes(v.Outcome) ? `invalid outcome ${v.Outcome}`
      : !PLACE_TYPES.includes(v.RecordedPlaceType) ? `invalid recorded place type ${v.RecordedPlaceType}`
      : v.Note !== null && (v.Note.length < 1 || v.Note.length > 500) ? 'note length'
      : !/^[0-9a-f]{64}$/.test(v.RequestFingerprint) && !v.RequestFingerprint.startsWith('fixture-') ? 'invalid request fingerprint'
      : v.LocationStatus === 'unavailable' ? (v.Latitude !== null || v.Longitude !== null || v.AccuracyMetres !== null ? 'unavailable location with coordinates' : null)
      : v.LocationStatus === 'captured' ? (v.Latitude === null || v.Longitude === null || v.AccuracyMetres === null || Math.abs(v.Latitude) > 90 || Math.abs(v.Longitude) > 180 || v.AccuracyMetres < 0 ? 'invalid captured location' : null)
      : `invalid location status ${v.LocationStatus}`;
    if (why) { reject('visits', v.Id, v.TeamId, why); continue; }
    const key = `${v.TeamId}_${v.ExecutiveId}_${v.SubmissionId}`;
    if (seenSubmission.has(key)) { reject('visits', v.Id, v.TeamId, 'duplicate submission identity'); continue; }
    seenSubmission.add(key);
    docs.visits.push({ id: v.Id, teamId: v.TeamId, data: {
      teamId: v.TeamId, executiveId: v.ExecutiveId, placeId: v.PlaceId, submissionId: v.SubmissionId, requestFingerprint: v.RequestFingerprint,
      recordedPlaceName: v.RecordedPlaceName, recordedPlaceType: v.RecordedPlaceType, outcome: v.Outcome, note: v.Note,
      visitedAtUtc: tsFromMicros(v.VisitedAtUtc), receivedAtUtc: tsFromMicros(v.ReceivedAtUtc), locationStatus: v.LocationStatus,
      latitude: v.Latitude, longitude: v.Longitude, accuracyMetres: v.AccuracyMetres,
    } });
    docs.visitSubmissions.push({ id: key, teamId: v.TeamId, data: {
      visitId: v.Id, requestFingerprint: v.RequestFingerprint, teamId: v.TeamId, executiveId: v.ExecutiveId, submissionId: v.SubmissionId,
    } });
  }
  return { docs, rejects, openInvitationsClosed: openInvitationClosed.size };
}

async function existingDocs(collection, ids) {
  const found = new Map();
  for (let i = 0; i < ids.length; i += 300) {
    const refs = ids.slice(i, i + 300).map((id) => db.collection(collection).doc(id));
    for (const snap of await db.getAll(...refs)) if (snap.exists) found.set(snap.id, snap.data());
  }
  return found;
}

/** Fields that legitimately change after import and must not be reported as conflicts on a rerun. */
const MUTABLE_AFTER_IMPORT = {
  accounts: ['authUid', 'openInvitationExpiresAtUtc'],
  activations: ['invalidatedAtUtc', 'claim'],
};
const withoutMutable = (entity, data) => {
  const copy = { ...data };
  for (const f of MUTABLE_AFTER_IMPORT[entity] ?? []) delete copy[f];
  return copy;
};

async function importFromPostgres() {
  const dryRun = flag('dry-run');
  const reportFile = option('report') ?? (dryRun ? 'import-dry-run.json' : 'import-report.json');
  const src = await readPostgres();
  if (!/_P02_Visits$/.test(src.migrationHead ?? '')) throw new Error(`Unexpected source schema head ${src.migrationHead}. Expected the P03 baseline (…_P02_Visits).`);
  const importedAt = Timestamp.now();
  const { docs, rejects, openInvitationsClosed } = plan(src, importedAt);

  const order = ['teams', 'accounts', 'accountEmails', 'activations', 'auditEvents', 'places', 'visits', 'visitSubmissions'];
  const sourceCounts = { teams: src.teams.length, accounts: src.accounts.length, accountEmails: src.accounts.length, activations: src.activations.length,
    auditEvents: src.audit.length, places: src.places.length, visits: src.visits.length, visitSubmissions: src.visits.length };
  const entities = {};
  const conflicts = [];
  const toWrite = [];
  for (const entity of order) {
    const planned = docs[entity];
    const existing = await existingDocs(entity, planned.map((d) => d.id));
    const counts = { source: sourceCounts[entity], planned: planned.length, rejected: rejects.filter((r) => r.entity === entity || (entity === 'accountEmails' && r.entity === 'accounts') || (entity === 'visitSubmissions' && r.entity === 'visits')).length, create: 0, unchanged: 0, conflict: 0 };
    for (const d of planned) {
      const current = existing.get(d.id);
      if (!current) { counts.create++; toWrite.push({ entity, ...d }); }
      else if (same(withoutMutable(entity, current), withoutMutable(entity, d.data))) counts.unchanged++;
      else { counts.conflict++; conflicts.push({ entity, id: d.id, teamId: d.teamId, reason: 'target document differs from source' }); }
    }
    entities[entity] = counts;
  }

  if (!dryRun) {
    for (let i = 0; i < toWrite.length; i += 400) {
      const batch = db.batch();
      for (const d of toWrite.slice(i, i + 400)) batch.create(db.collection(d.entity).doc(d.id), d.data);
      await batch.commit();
    }
  }

  const perTeam = {};
  for (const entity of order) {
    for (const d of docs[entity]) {
      perTeam[d.teamId] ??= {};
      perTeam[d.teamId][entity] = (perTeam[d.teamId][entity] ?? 0) + 1;
    }
  }
  const report = {
    mode: dryRun ? 'dry-run' : 'import', target: projectId, sourceMigrationHead: src.migrationHead, ranAt: new Date().toISOString(),
    entities, perTeam, rejects, conflicts, openInvitationsClosed,
    credentialPolicy: 'No password hashes migrated. Accounts get authUid=null; owners: set-owner-password; active executives: owner sends a New link (account_reactivated).',
  };
  writeFileSync(reportFile, JSON.stringify(report, null, 2));
  console.log(`${dryRun ? 'DRY RUN — nothing written' : 'IMPORT'} from ${src.migrationHead} to ${projectId}`);
  console.table(entities);
  console.log(`Rejected: ${rejects.length}   Conflicts: ${conflicts.length}   Open invitations closed: ${openInvitationsClosed}   Report: ${reportFile}`);
  if (conflicts.length) process.exitCode = 1;
}

// ------------------------------------------------------------------ reconciliation

async function reconcile() {
  const reportFile = option('report') ?? 'reconcile-report.json';
  const src = await readPostgres();
  const { docs, rejects } = plan(src, Timestamp.now());
  const order = ['teams', 'accounts', 'accountEmails', 'activations', 'auditEvents', 'places', 'visits', 'visitSubmissions'];
  const result = { entities: {}, perTeam: {}, mismatches: [], rejectsFromSource: rejects.length };

  for (const entity of order) {
    const planned = docs[entity];
    const existing = await existingDocs(entity, planned.map((d) => d.id));
    // Firestore documents of this entity for the imported teams (to find extras the source does not have).
    let targetCount = 0;
    const teamIds = [...new Set(planned.map((d) => d.teamId))];
    if (entity === 'teams') targetCount = existing.size;
    else if (entity === 'accountEmails') targetCount = existing.size;
    else {
      for (let i = 0; i < teamIds.length; i += 30) {
        const snap = await db.collection(entity).where('teamId', 'in', teamIds.slice(i, i + 30)).count().get();
        targetCount += snap.data().count;
      }
    }
    let matched = 0;
    for (const d of planned) {
      const current = existing.get(d.id);
      if (!current) { result.mismatches.push({ entity, id: d.id, problem: 'missing in Firestore' }); continue; }
      if (!same(withoutMutable(entity, current), withoutMutable(entity, d.data))) {
        const fields = Object.keys({ ...current, ...d.data }).filter((k) => JSON.stringify(canonical(current[k])) !== JSON.stringify(canonical(d.data[k])) && !(MUTABLE_AFTER_IMPORT[entity] ?? []).includes(k));
        result.mismatches.push({ entity, id: d.id, problem: `fields differ: ${fields.join(', ')}` });
        continue;
      }
      matched++;
    }
    result.entities[entity] = { sourceValid: planned.length, inFirestore: targetCount, matchedFieldByField: matched };
    for (const d of planned) {
      result.perTeam[d.teamId] ??= {};
      result.perTeam[d.teamId][entity] = (result.perTeam[d.teamId][entity] ?? 0) + 1;
    }
  }
  result.ranAt = new Date().toISOString();
  result.ok = result.mismatches.length === 0 && Object.values(result.entities).every((e) => e.matchedFieldByField === e.sourceValid);
  writeFileSync(reportFile, JSON.stringify(result, null, 2));
  console.table(result.entities);
  console.log(`Mismatches: ${result.mismatches.length}. Source rows rejected by validation: ${rejects.length}. ${result.ok ? 'RECONCILED' : 'NOT RECONCILED'}. Report: ${reportFile}`);
  if (!result.ok) process.exitCode = 1;
}

// ------------------------------------------------------------------ run

try {
  if (command === 'bootstrap-owner') await bootstrapOwner();
  else if (command === 'set-owner-password') await setOwnerPassword();
  else if (command === 'import') await importFromPostgres();
  else if (command === 'reconcile') await reconcile();
  else usage(`Unknown command ${command}.`);
  process.exit(process.exitCode ?? 0);
} catch (error) {
  console.error(`error: ${error.message}`);
  process.exit(2);
}