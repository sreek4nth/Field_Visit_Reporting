// UTC instants, team-timezone dates and .NET-compatible formats.
import { Timestamp } from 'firebase-admin/firestore';

const DOTNET_EPOCH_TICKS = 621_355_968_000_000_000n;

/** Parsed UTC instant with the precision the client sent (up to 7 fractional digits, like .NET DateTimeOffset). */
export interface UtcInstant {
  timestamp: Timestamp;
  /** .NET ticks (100 ns since 0001-01-01), used by the P02 request fingerprint. */
  ticks: bigint;
  ms: number;
}

const ISO = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.(\d{1,7}))?(Z|[+-]\d{2}:\d{2})$/;

/**
 * Parses an ISO 8601 date-time. Returns 'not_utc' for a valid time with a non-zero offset and null when unreadable.
 */
export function parseUtc(text: unknown): UtcInstant | 'not_utc' | null {
  if (typeof text !== 'string') return null;
  const m = ISO.exec(text);
  if (!m) return null;
  const [, y, mo, d, h, mi, s, frac = '', zone] = m;
  const baseMs = Date.UTC(+y, +mo - 1, +d, +h, +mi, +s);
  const check = new Date(baseMs);
  if (Number.isNaN(baseMs) || check.getUTCFullYear() !== +y || check.getUTCMonth() !== +mo - 1 || check.getUTCDate() !== +d || +h > 23 || +mi > 59 || +s > 59) {
    return null;
  }
  if (zone !== 'Z' && zone !== '+00:00' && zone !== '-00:00') return 'not_utc';
  const fraction7 = BigInt(frac.padEnd(7, '0'));
  const seconds = Math.floor(baseMs / 1000);
  const nanos = Number(fraction7) * 100;
  return {
    timestamp: new Timestamp(seconds, nanos),
    ticks: BigInt(seconds) * 10_000_000n + fraction7 + DOTNET_EPOCH_TICKS,
    ms: baseMs + Math.floor(nanos / 1_000_000),
  };
}

/** UTC JSON format matching System.Text.Json for DateTime (Kind=Utc): trailing fractional zeros removed. */
export function formatUtc(ts: Timestamp): string {
  const base = new Date(ts.seconds * 1000).toISOString().slice(0, 19);
  const fraction = String(ts.nanoseconds).padStart(9, '0').slice(0, 7).replace(/0+$/, '');
  return `${base}${fraction ? `.${fraction}` : ''}Z`;
}

export const nowTimestamp = (): Timestamp => Timestamp.fromMillis(Date.now());

interface LocalParts { year: number; month: number; day: number; hour: number; minute: number; second: number }

const formatters = new Map<string, Intl.DateTimeFormat>();
function partsIn(ms: number, timeZone: string): LocalParts {
  let f = formatters.get(timeZone);
  if (!f) {
    f = new Intl.DateTimeFormat('en-US', {
      timeZone, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit',
    });
    formatters.set(timeZone, f);
  }
  const p: Record<string, number> = {};
  for (const part of f.formatToParts(new Date(ms))) if (part.type !== 'literal') p[part.type] = Number(part.value);
  return { year: p.year, month: p.month, day: p.day, hour: p.hour, minute: p.minute, second: p.second };
}

/** Offset of the zone from UTC at an instant, in minutes. */
export function offsetMinutes(ms: number, timeZone: string): number {
  const p = partsIn(ms, timeZone);
  const asUtc = Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second);
  return Math.round((asUtc - Math.floor(ms / 1000) * 1000) / 60_000);
}

export function isValidTimeZone(timeZone: string): boolean {
  try {
    new Intl.DateTimeFormat('en-US', { timeZone });
    return true;
  } catch {
    return false;
  }
}

/** Local calendar date (yyyy-MM-dd) of an instant in the zone. */
export function localDate(ms: number, timeZone: string): string {
  const p = partsIn(ms, timeZone);
  return `${p.year}-${String(p.month).padStart(2, '0')}-${String(p.day).padStart(2, '0')}`;
}

/** yyyy-MM-dd ± days. */
export function addDays(date: string, days: number): string {
  const [y, m, d] = date.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d + days)).toISOString().slice(0, 10);
}

export function dayNumber(date: string): number {
  const [y, m, d] = date.split('-').map(Number);
  return Math.round(Date.UTC(y, m - 1, d) / 86_400_000);
}

/** Local midnight of a date in the zone, as a UTC epoch ms. Skips a DST gap in 15-minute steps (as P02). */
export function localMidnightUtcMs(date: string, timeZone: string): number {
  const [y, m, d] = date.split('-').map(Number);
  for (let minutes = 0; minutes < 24 * 60; minutes += 15) {
    const wallAsUtc = Date.UTC(y, m - 1, d, 0, minutes);
    // Two passes settle the offset for the candidate instant.
    let guess = wallAsUtc - offsetMinutes(wallAsUtc, timeZone) * 60_000;
    guess = wallAsUtc - offsetMinutes(guess, timeZone) * 60_000;
    const p = partsIn(guess, timeZone);
    if (p.year === y && p.month === m && p.day === d && p.hour * 60 + p.minute === minutes) return guess;
  }
  throw new Error(`No local midnight for ${date} in ${timeZone}`);
}

/** Local ISO 8601 with offset, e.g. 2026-11-20T00:00:00+05:30 (P03 CSV visit_datetime). */
export function localIso(ts: Timestamp, timeZone: string): string {
  const ms = ts.seconds * 1000;
  const p = partsIn(ms, timeZone);
  const off = offsetMinutes(ms, timeZone);
  const sign = off < 0 ? '-' : '+';
  const abs = Math.abs(off);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${p.year}-${pad(p.month)}-${pad(p.day)}T${pad(p.hour)}:${pad(p.minute)}:${pad(p.second)}${sign}${pad(Math.floor(abs / 60))}:${pad(abs % 60)}`;
}

export function isIsoDate(text: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(text)) return false;
  const [y, m, d] = text.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  return dt.getUTCFullYear() === y && dt.getUTCMonth() === m - 1 && dt.getUTCDate() === d;
}