// Place lookup and owner place management (P01 AdminEndpoints, converted).
import type { CurrentAccount } from './access.js';
import { compareText } from './accounts.js';
import { db } from './firebase.js';
import { uuidv7 } from './ids.js';
import { Problems } from './problems.js';
import { nowTimestamp } from './time.js';
import { Collections, Limits, PlaceTypes, type PlaceType } from './values.js';

const places = () => db.collection(Collections.Places);

interface PlaceDoc { teamId: string; name: string; type: PlaceType; isActive: boolean }

const byName = (a: { name: string; id: string }, b: { name: string; id: string }) => compareText(a.name, b.name) || compareText(a.id, b.id);

/** Both roles: active places of the caller's team, literal case-insensitive "contains" search, name order, at most 100. */
export async function searchPlaces(me: CurrentAccount, q: unknown) {
  const text = (typeof q === 'string' ? q : '').trim().toLowerCase();
  const snap = await places().where('teamId', '==', me.teamId).where('isActive', '==', true).get();
  return snap.docs
    .map((d) => ({ id: d.id, ...(d.data() as PlaceDoc) }))
    .filter((p) => text.length === 0 || p.name.toLowerCase().includes(text))
    .sort(byName)
    .slice(0, Limits.PlaceSearchMax)
    .map((p) => ({ id: p.id, name: p.name, type: p.type }));
}

export async function listAdminPlaces(me: CurrentAccount) {
  const snap = await places().where('teamId', '==', me.teamId).get();
  return snap.docs
    .map((d) => ({ id: d.id, ...(d.data() as PlaceDoc) }))
    .sort(byName)
    .map(view);
}

function validate(body: Record<string, unknown>): { name: string; type: PlaceType } {
  const name = typeof body.name === 'string' ? body.name.trim() : '';
  const type = (typeof body.type === 'string' ? body.type.trim() : '') as PlaceType;
  const errors: Record<string, string[]> = {};
  if (name.length === 0 || name.length > Limits.PlaceNameMax) errors.name = [`Enter a place name of up to ${Limits.PlaceNameMax} characters.`];
  if (!PlaceTypes.includes(type)) errors.type = ['Choose Office, Doctor/Clinic or Medical Store.'];
  if (Object.keys(errors).length > 0) throw Problems.validation(errors);
  return { name, type };
}

export async function createPlace(me: CurrentAccount, body: Record<string, unknown>) {
  const { name, type } = validate(body);
  const id = uuidv7();
  const now = nowTimestamp();
  await places().doc(id).create({ teamId: me.teamId, name, type, isActive: true, createdAtUtc: now, updatedAtUtc: now });
  return view({ id, name, type, isActive: true });
}

export async function updatePlace(me: CurrentAccount, id: string, body: Record<string, unknown>) {
  const ref = places().doc(id);
  return db.runTransaction(async (tx) => {
    const place = (await tx.get(ref)).data() as PlaceDoc | undefined;
    if (!place || place.teamId !== me.teamId) throw Problems.notFound(); // team check before validation, as P01
    const { name, type } = validate(body);
    tx.update(ref, { name, type, updatedAtUtc: nowTimestamp() });
    return view({ id, name, type, isActive: place.isActive });
  });
}

export async function deactivatePlace(me: CurrentAccount, id: string): Promise<void> {
  const ref = places().doc(id);
  await db.runTransaction(async (tx) => {
    const place = (await tx.get(ref)).data() as PlaceDoc | undefined;
    if (!place || place.teamId !== me.teamId) throw Problems.notFound();
    if (place.isActive) tx.update(ref, { isActive: false, updatedAtUtc: nowTimestamp() });
  });
}

const view = (p: { id: string; name: string; type: PlaceType; isActive: boolean }) => ({ id: p.id, name: p.name, type: p.type, isActive: p.isActive });