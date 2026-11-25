// Owner reporting (P03 ReportService, converted). One filter definition drives summary, page rows and CSV.
import { Timestamp, type DocumentData, type Query, type Transaction } from 'firebase-admin/firestore';
import type { CurrentAccount } from './access.js';
import { db } from './firebase.js';
import { parseUuid } from './ids.js';
import { Problems } from './problems.js';
import { addDays, dayNumber, formatUtc, isIsoDate, localDate, localIso, localMidnightUtcMs } from './time.js';
import { Collections, Limits, locationLabels, outcomeLabels, placeTypeLabels, PlaceTypes, Roles, type LocationStatus, type Outcome, type PlaceType } from './values.js';

export interface ReportFilter {
  teamId: string;
  timeZone: string;
  from: string;
  to: string;
  start: Timestamp;
  end: Timestamp;
  executiveId: string | null;
  placeType: PlaceType | null;
}

const first = (v: unknown): string | null => (Array.isArray(v) ? (typeof v[0] === 'string' ? v[0] : null) : typeof v === 'string' ? v : null);

/** Reads from, to, executiveId and placeType. Omit both dates for Today. Same validation and messages as P03. */
export async function parseFilter(me: CurrentAccount, query: Record<string, unknown>): Promise<ReportFilter> {
  const errors: Record<string, string[]> = {};
  const today = localDate(Date.now(), me.timeZone);
  const fromText = first(query.from), toText = first(query.to);
  let from = today, to = today;
  if ((fromText === null) !== (toText === null)) {
    errors.from = ['Choose both a start date and an end date, or neither for Today.'];
  } else if (fromText !== null && toText !== null) {
    if (!isIsoDate(fromText)) errors.from = ['Use a date in the format YYYY-MM-DD.'];
    else from = fromText;
    if (!isIsoDate(toText)) errors.to = ['Use a date in the format YYYY-MM-DD.'];
    else to = toText;
    if (Object.keys(errors).length === 0 && to < from) errors.to = ['The end date must be on or after the start date.'];
    if (Object.keys(errors).length === 0 && dayNumber(to) - dayNumber(from) + 1 > Limits.ReportMaxRangeDays) {
      errors.to = [`Choose a range of at most ${Limits.ReportMaxRangeDays} days.`];
    }
  }

  let placeType = first(query.placeType);
  if (placeType !== null && placeType.trim() === '') placeType = null;
  else if (placeType !== null && !PlaceTypes.includes(placeType as PlaceType)) errors.placeType = ['Choose Office, Doctor/Clinic or Medical Store.'];

  let executiveId: string | null = null;
  const executiveText = first(query.executiveId);
  if (executiveText !== null && executiveText.trim() !== '') {
    executiveId = parseUuid(executiveText.trim());
    if (!executiveId) errors.executiveId = ['Choose an executive from the list.'];
  }

  if (Object.keys(errors).length > 0) throw Problems.validation(errors);

  // The executive filter must name an executive in the owner's own team (active or inactive).
  if (executiveId) {
    const account = (await db.collection(Collections.Accounts).doc(executiveId).get()).data();
    if (!account || account.teamId !== me.teamId || account.role !== Roles.Executive) throw Problems.notFound();
  }

  return {
    teamId: me.teamId, timeZone: me.timeZone, from, to,
    start: Timestamp.fromMillis(localMidnightUtcMs(from, me.timeZone)),
    end: Timestamp.fromMillis(localMidnightUtcMs(addDays(to, 1), me.timeZone)),
    executiveId, placeType: placeType as PlaceType | null,
  };
}

/** The single team-scoped visit query shared by summary, rows and export, in report order. */
function matching(f: ReportFilter): Query {
  let q: Query = db.collection(Collections.Visits).where('teamId', '==', f.teamId);
  if (f.executiveId) q = q.where('executiveId', '==', f.executiveId);
  if (f.placeType) q = q.where('recordedPlaceType', '==', f.placeType);
  return q.where('visitedAtUtc', '>=', f.start).where('visitedAtUtc', '<', f.end)
    .orderBy('visitedAtUtc', 'desc').orderBy('__name__', 'desc');
}

async function names(tx: Transaction | null, ids: string[]): Promise<Map<string, string>> {
  const unique = [...new Set(ids)];
  if (unique.length === 0) return new Map();
  const refs = unique.map((id) => db.collection(Collections.Accounts).doc(id));
  const snaps = tx ? await tx.getAll(...refs) : await db.getAll(...refs);
  return new Map(snaps.map((s) => [s.id, (s.data()?.displayName as string) ?? '']));
}

export function readPaging(query: Record<string, unknown>): { page: number; pageSize: number } {
  const errors: Record<string, string[]> = {};
  const read = (key: string, fallback: number) => {
    const text = first(query[key]);
    if (text === null || text === '') return fallback;
    return /^[+-]?\d+$/.test(text.trim()) ? Number(text.trim()) : NaN;
  };
  const page = read('page', 1);
  const pageSize = read('pageSize', Limits.ReportDefaultPageSize);
  if (!Number.isInteger(page) || page < 1) errors.page = ['Page must be 1 or more.'];
  if (!Number.isInteger(pageSize) || pageSize < 1 || pageSize > Limits.ReportMaxPageSize) {
    errors.pageSize = [`Page size must be between 1 and ${Limits.ReportMaxPageSize}.`];
  }
  if (Object.keys(errors).length > 0) throw Problems.validation(errors);
  return { page, pageSize };
}

export async function report(f: ReportFilter, page: number, pageSize: number) {
  // Totals, groups and page rows come from one read-only snapshot.
  const { keys, rows, nameMap } = await db.runTransaction(async (tx) => {
    const keySnap = await tx.get(matching(f).select('visitedAtUtc', 'executiveId'));
    const keys = keySnap.docs.map((d) => ({ id: d.id, visitedAtUtc: d.get('visitedAtUtc') as Timestamp, executiveId: d.get('executiveId') as string }));
    const pageKeys = keys.slice((page - 1) * pageSize, page * pageSize);
    const rowSnaps = pageKeys.length ? await tx.getAll(...pageKeys.map((k) => db.collection(Collections.Visits).doc(k.id))) : [];
    const nameMap = await names(tx, keys.map((k) => k.executiveId));
    return { keys, rows: rowSnaps.map((s) => ({ id: s.id, data: s.data()! })), nameMap };
  }, { readOnly: true });

  const byDayMap = new Map<string, number>();
  for (const k of keys) {
    const day = localDate(k.visitedAtUtc.toMillis(), f.timeZone);
    byDayMap.set(day, (byDayMap.get(day) ?? 0) + 1);
  }
  const byExecMap = new Map<string, number>();
  for (const k of keys) byExecMap.set(k.executiveId, (byExecMap.get(k.executiveId) ?? 0) + 1);

  const caseless = new Intl.Collator('en', { sensitivity: 'accent' });
  return {
    timeZone: f.timeZone,
    from: f.from,
    to: f.to,
    totalVisits: keys.length,
    byDay: [...byDayMap].sort(([a], [b]) => (a < b ? -1 : 1)).map(([date, count]) => ({ date, count })),
    byExecutive: [...byExecMap]
      .map(([executiveId, count]) => ({ executiveId, executiveName: nameMap.get(executiveId) ?? '', count }))
      .sort((a, b) => b.count - a.count || caseless.compare(a.executiveName, b.executiveName) || (a.executiveId < b.executiveId ? -1 : 1)),
    page,
    pageSize,
    items: rows.map((r) => row(r.id, r.data, nameMap)),
  };
}

function row(id: string, v: DocumentData, nameMap: Map<string, string>) {
  return {
    id,
    placeId: v.placeId,
    placeName: v.recordedPlaceName,
    placeType: v.recordedPlaceType,
    outcome: v.outcome,
    note: v.note ?? null,
    visitedAtUtc: formatUtc(v.visitedAtUtc),
    locationStatus: v.locationStatus,
    executiveId: v.executiveId,
    executiveName: nameMap.get(v.executiveId) ?? '',
  };
}

export async function detail(me: CurrentAccount, id: string) {
  const snap = await db.collection(Collections.Visits).doc(id).get();
  const v = snap.data();
  if (!v || v.teamId !== me.teamId) throw Problems.notFound();
  const nameMap = await names(null, [v.executiveId]);
  // Same field order as the P03 VisitDetail record, so the JSON is identical.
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
    executiveId: v.executiveId,
    executiveName: nameMap.get(v.executiveId) ?? '',
    location: { status: v.locationStatus, latitude: v.latitude ?? null, longitude: v.longitude ?? null, accuracyMetres: v.accuracyMetres ?? null },
  };
}

/** Every matching row in report order, independent of paging. Built completely before sending. */
export async function exportCsv(f: ReportFilter): Promise<{ fileName: string; content: Buffer }> {
  const snap = await matching(f).get();
  const nameMap = await names(null, snap.docs.map((d) => d.get('executiveId') as string));
  let csv = 'visit_id,visit_datetime,executive,place,place_type,outcome,note,location_status\r\n';
  for (const d of snap.docs) {
    const v = d.data();
    csv += [
      d.id,
      localIso(v.visitedAtUtc, f.timeZone),
      csvText(nameMap.get(v.executiveId) ?? '', true),
      csvText(v.recordedPlaceName, true),
      csvText(placeTypeLabels[v.recordedPlaceType as PlaceType] ?? v.recordedPlaceType),
      csvText(outcomeLabels[v.outcome as Outcome] ?? v.outcome),
      csvText(v.note ?? '', true),
      csvText(locationLabels[v.locationStatus as LocationStatus] ?? v.locationStatus),
    ].join(',') + '\r\n';
  }
  const fileName = f.from === f.to ? `visits_${f.from}.csv` : `visits_${f.from}_to_${f.to}.csv`;
  // UTF-8 with a byte-order mark so spreadsheet tools read non-English names correctly.
  return { fileName, content: Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from(csv, 'utf8')]) };
}

/** RFC 4180 field with spreadsheet formula neutralization for user-entered text (P03 Csv.Text). */
export function csvText(value: string, userEntered = false): string {
  if (userEntered && value.length > 0 && '=+-@\t\r'.includes(value[0])) value = `'${value}`;
  const mustQuote = /[,"\r\n]/.test(value) || value !== dotnetTrim(value);
  return mustQuote ? `"${value.replaceAll('"', '""')}"` : value;
}

/** .NET string.Trim() whitespace set (char.IsWhiteSpace), which includes U+0085 unlike JS trim. */
const dotnetTrim = (s: string) => s.replace(/^[\s\u0085]+|[\s\u0085]+$/g, '');