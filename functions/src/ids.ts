import { createHash, randomBytes } from 'node:crypto';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Lower-case canonical UUID, or null. Matches the P03 `{id:guid}` route constraint and Guid binding. */
export function parseUuid(text: unknown): string | null {
  return typeof text === 'string' && UUID.test(text) ? text.toLowerCase() : null;
}

export const EMPTY_UUID = '00000000-0000-0000-0000-000000000000';

/** Time-ordered UUID version 7 (same family as Guid.CreateVersion7 in P03). */
export function uuidv7(): string {
  const bytes = randomBytes(16);
  const ms = BigInt(Date.now());
  for (let i = 0; i < 6; i++) bytes[i] = Number((ms >> BigInt(8 * (5 - i))) & 0xffn);
  bytes[6] = (bytes[6] & 0x0f) | 0x70;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  const h = bytes.toString('hex');
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
}

/** Invitation token: 256 random bits, base64url (as P01 ActivationTokens.NewToken). */
export const newActivationToken = (): string => randomBytes(32).toString('base64url');

/** Only the SHA-256 digest of an invitation token is stored (as P01 ActivationTokens.Digest). */
export const tokenDigest = (token: string): string => createHash('sha256').update(token, 'utf8').digest('hex');

export const sha256Hex = (text: string): string => createHash('sha256').update(text, 'utf8').digest('hex');