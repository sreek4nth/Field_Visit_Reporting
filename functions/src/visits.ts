// Duplicate-safe visit recording and own history (P02 VisitService, converted).
// One logical submission — (team, executive, submission ID) — produces exactly one stored visit.
import { Timestamp, type DocumentData } from 'firebase-admin/firestore';
import type { CurrentAccount } from './access.js';
import { db } from './firebase.js';
import { EMPTY_UUID, parseUuid, sha256Hex, uuidv7 } from './ids.js';
import { Problem, Problems } from './problems.js';
import { addDays, formatUtc, localDate, localMidnightUtcMs, nowTimestamp, parseUtc } from './time.js';
import { AccountStatuses, Collections, Limits, Outcomes, type LocationStatus, type Outcome } from './values.js';

export interface NormalizedVisit {
  submissionId: string;
  placeId: string;
  outcome: Outcome;
  note: string | null;
  visitedAt: Timestamp;
  visitedTicks: bigint;
  locationStatus: LocationStatus;
  latitude: number | null;
  longitude: number | null;
  accuracyMetres: number | null;
}

const visits = () => db.collection(Collections.Visits);
export const submissionRef = (teamId: string, executiveId: string, submissionId: string) =>
  db.collection(Collections.VisitSubmissions).doc(`${teamId}_${executiveId}_${submissionId}`);

const num = (v: unknown): number | null | 'invalid' => (v === null || v === undefined ? null : typeof v === 'number' ? v : 'invalid');

/** Same rules and messages as P02 VisitService.Validate. */
export function validateVisit(body: Record<string, unknown>, receivedMs: number): NormalizedVisit {
  const errors: Record<string, string[]> = {};

  const submissionId = parseUuid(body.submissionId);
  if (!submissionId || submissionId === EMPTY_UUID) errors.submissionId = ['A submission ID is required.'];
  const placeId = parseUuid(body.placeId);
  if (!placeId || placeId === EMPTY_UUID) errors.placeId = ['Choose a place.'];

  const outcome = (typeof body.outcome === 'string' ? body.outcome.trim() : '') as Outcome;
  if (!Outcomes.includes(outcome)) errors.outcome = ['Choose Met, Contact unavailable or Follow-up needed.'];

  let note = typeof body.note === 'string' ? body.note.replaceAll('\r\n', '\n').trim() : null;
  if (!note) note = null;
  if (note !== null && note.length > Limits.NoteMax) errors.note = [`Keep the note to ${Limits.NoteMax} characters.`];

  const parsed = parseUtc(body.visitedAtUtc);
  if (parsed === null || parsed === 'not_utc') {
    errors.visitedAtUtc = ['Send the visit time in UTC.'];
  } else if (parsed.ms > receivedMs + Limits.VisitClockSkewMs || parsed.ms < receivedMs - Limits.VisitMaxAgeMs) {
    errors.visitedAtUtc = ['The visit time is outside the accepted range. Check the device clock.'];
  }

  const location = (body.location && typeof body.location === 'object' ? body.location : {}) as Record<string, unknown>;
  const status = (typeof location.status === 'string' ? location.status.trim() : '') as LocationStatus;
  const lat = num(location.latitude), lon = num(location.longitude), acc = num(location.accuracyMetres);
  const finite = (v: number | null | 'invalid'): v is number => typeof v === 'number' && Number.isFinite(v);
  if (!body.location || typeof body.location !== 'object') {
    errors.location = ['Location status must be captured or unavailable.'];
  } else if (status === 'captured') {
    if (!finite(lat) || lat < -90 || lat > 90 || !finite(lon) || lon < -180 || lon > 180 || !finite(acc) || acc < 0) {
      errors.location = ['A captured location needs a valid latitude, longitude and accuracy.'];
    }
  } else if (status === 'unavailable') {
    if (lat !== null || lon !== null || acc !== null) errors.location = ['An unavailable location must not include coordinates or accuracy.'];
  } else {
    errors.location = ['Location status must be captured or unavailable.'];
  }

  if (Object.keys(errors).length > 0) throw Problems.validation(errors);
  const instant = parsed as Exclude<ReturnType<typeof parseUtc>, null | 'not_utc'>;
  return {
    submissionId: submissionId!, placeId: placeId!, outcome, note,
    visitedAt: instant.timestamp, visitedTicks: instant.ticks,
    locationStatus: status,
    latitude: status === 'captured' ? (lat as number) : null,
    longitude: status === 'captured' ? (lon as number) : null,
    accuracyMetres: status === 'captured' ? (acc as number) : null,
  };
}

/** .NET Core 3.0+ double.ToString("R", InvariantCulture): plain digits when -5 < exponent < 17, otherwise d.dddE±XX. */
export function dotnetRoundTrip(value: number | null): string {
  if (value === null) return '';
  if (Object.is(value, -0)) return '-0';
  if (value === 0) return '0';
  const [mantissa, exp] = value.toExponential().split('e');
  const e = Number(exp);
  if (e >= 17 || e <= -5) {
    const digits = mantissa.replace(/\.?0+$/, '');
    return `${digits}E${e < 0 ? '-' : '+'}${String(Math.abs(e)).padStart(2, '0')}`;
  }
  return String(value);
}

/** Stable digest of the normalized request — identical to P02 VisitService.Fingerprint. */
export function fingerprint(v: NormalizedVisit): string {
  const canonical = [
    'v1', v.placeId, v.outcome, v.note ?? '', v.visitedTicks.toString(), v.locationStatus,
    dotnetRoundTrip(v.latitude), dotnetRoundTrip(v.longitude), dotnetRoundTrip(v.accuracyMetres),
  ].join('\u001f');
  return sha256Hex(canonical);
}

export function visitView(id: string, v: DocumentData) {
  return {
    id,
    placeId: v.placeId,
    placeName: v.recordedPlaceName,
    placeType: v.recordedPlaceType,
    outcome: v.outcome,
    note: v.note ?? null,
    visitedAtUtc: formatUtc(v.visitedAtUtc),
    receivedAtUtc: formatUtc(v.receivedAtUtc),
    locationStatus: v.locationStatus,
  };
}

/** Returns [status, body]: 201 new visit, 200 matching replay. Throws 404, 409 place_inactive / submission_conflict. */
export async function submitVisit(me: CurrentAccount, body: Record<string, unknown>): Promise<[number, unknown]> {
  const received = nowTimestamp();
  const request = validateVisit(body, received.toMillis());
  const print = fingerprint(request);
  const keyRef = submissionRef(me.teamId, me.id, request.submissionId);

  const attempt = () => db.runTransaction(async (tx): Promise<[number, unknown]> => {
    // A replay is answered before current place activity, so an accepted visit can be confirmed again
    // after its place is renamed or deactivated.
    const key = (await tx.get(keyRef)).data();
    if (key) {
      const original = (await tx.get(visits().doc(key.visitId))).data();
      if (!original) throw new Problem(500, 'server_error', 'Submission key without a visit.');
      return replay(key.visitId, original, key.requestFingerprint, print);
    }

    const accountRef = db.collection(Collections.Accounts).doc(me.id);
    const placeRef = db.collection(Collections.Places).doc(request.placeId);
    const [accountSnap, placeSnap] = await tx.getAll(accountRef, placeRef);
    const account = accountSnap.data();
    if (!account || account.status !== AccountStatuses.Active || account.teamId !== me.teamId) {
      throw Problems.unauthenticated('session_ended');
    }
    const place = placeSnap.data();
    if (!place || place.teamId !== me.teamId) throw Problems.notFound();
    if (!place.isActive) throw Problems.conflict('place_inactive', 'This place is no longer available. Choose another place.');

    const id = uuidv7();
    const visit = {
      teamId: me.teamId,
      executiveId: me.id,
      placeId: request.placeId,
      submissionId: request.submissionId,
      requestFingerprint: print,
      recordedPlaceName: place.name,
      recordedPlaceType: place.type,
      outcome: request.outcome,
      note: request.note,
      visitedAtUtc: request.visitedAt,
      receivedAtUtc: received,
      locationStatus: request.locationStatus,
      latitude: request.latitude,
      longitude: request.longitude,
      accuracyMetres: request.accuracyMetres,
    };
    tx.create(keyRef, { visitId: id, requestFingerprint: print, teamId: me.teamId, executiveId: me.id, submissionId: request.submissionId });
    tx.create(visits().doc(id), visit);
    return [201, visitView(id, visit)];
  });

  try {
    return await attempt();
  } catch (error) {
    // A concurrent request with the same submission committed first: answer from the winning record.
    if ((error as { code?: number }).code === 6) return attempt();
    throw error;
  }
}

function replay(visitId: string, original: DocumentData, storedPrint: string, print: string): [number, unknown] {
  if (storedPrint !== print) {
    throw Problems.conflict('submission_conflict', 'This save was already recorded with different details. Check My Visits before saving again.');
  }
  return [200, visitView(visitId, original)];
}

export async function mineToday(me: CurrentAccount) {
  const today = localDate(Date.now(), me.timeZone);
  const start = Timestamp.fromMillis(localMidnightUtcMs(today, me.timeZone));
  const end = Timestamp.fromMillis(localMidnightUtcMs(addDays(today, 1), me.timeZone));
  const snap = await visits()
    .where('teamId', '==', me.teamId)
    .where('executiveId', '==', me.id)
    .where('visitedAtUtc', '>=', start)
    .where('visitedAtUtc', '<', end)
    .orderBy('visitedAtUtc', 'desc')
    .orderBy('__name__', 'desc')
    .get();
  return { businessDate: today, timeZone: me.timeZone, items: snap.docs.map((d) => visitView(d.id, d.data())) };
}