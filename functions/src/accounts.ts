// Account access changes (P01 AccountService, converted). Every accepted change and its audit event commit in one
// Firestore transaction. Auth (credential) steps run outside the transaction and are retry-safe:
// access stays denied until the Firestore account is `active` with `authUid` set.
import type { Request } from 'express';
import { Timestamp, type Transaction } from 'firebase-admin/firestore';
import type { CurrentAccount } from './access.js';
import { auth, db } from './firebase.js';
import { newActivationToken, tokenDigest, uuidv7 } from './ids.js';
import { Problems } from './problems.js';
import { formatUtc, nowTimestamp } from './time.js';
import { AccessActions, AccountStatuses, Collections, Limits, Roles } from './values.js';

const INVITATION_HOURS = Number(process.env.INVITATION_LIFETIME_HOURS ?? 24);
const CLAIM_MS = 60_000;

const accounts = () => db.collection(Collections.Accounts);
const activations = () => db.collection(Collections.Activations);
export const emailKeyRef = (emailKey: string) => db.collection(Collections.AccountEmails).doc(encodeURIComponent(emailKey));

/** Same normalization as ASP.NET Identity's default lookup normalizer (upper invariant). */
export const normalizeEmail = (email: string) => email.toUpperCase();

export function isEmail(value: string): boolean {
  if (value.length === 0 || value.length > Limits.EmailMax || /\s/.test(value)) return false;
  return /^[^@"(),:;<>[\]\\]+@[^@"(),:;<>[\]\\]+$/.test(value) && !value.startsWith('.') && !value.includes('..');
}

export function writeAudit(tx: Transaction, teamId: string, actorId: string, targetId: string, action: string, at: Timestamp) {
  const id = uuidv7();
  tx.create(db.collection(Collections.AuditEvents).doc(id), {
    teamId, actorAccountId: actorId, targetAccountId: targetId, action, occurredAtUtc: at,
  });
}

function activationUrl(req: Request, token: string): string {
  const configured = (process.env.PUBLIC_ORIGIN ?? '').trim();
  let origin = configured;
  if (!origin) {
    const host = req.get('x-forwarded-host') ?? req.get('host') ?? 'localhost';
    const proto = (req.get('x-forwarded-proto') ?? req.protocol ?? 'http').split(',')[0];
    origin = `${proto}://${host}`;
  }
  return `${origin.replace(/\/$/, '')}/activate#token=${token}`;
}

function newActivation(tx: Transaction, teamId: string, accountId: string, now: Timestamp) {
  const token = newActivationToken();
  const expiresAtUtc = Timestamp.fromMillis(now.toMillis() + INVITATION_HOURS * 3_600_000);
  tx.create(activations().doc(tokenDigest(token)), {
    id: uuidv7(), teamId, accountId, createdAtUtc: now, expiresAtUtc, consumedAtUtc: null, invalidatedAtUtc: null, claim: null,
  });
  return { token, expiresAtUtc };
}

async function invalidateOpenActivations(tx: Transaction, accountId: string, now: Timestamp) {
  // An account has only a few invitations; filtering open ones here avoids a null-equality query.
  const all = await tx.get(activations().where('accountId', '==', accountId));
  const open = all.docs.filter((d) => !d.get('consumedAtUtc') && !d.get('invalidatedAtUtc'));
  return () => open.forEach((d) => tx.update(d.ref, { invalidatedAtUtc: now, claim: null }));
}

/** Imported active accounts have no Firebase credential until they redeem a new link. */
const needsNewLink = (a: FirebaseFirestore.DocumentData) => a.status === AccountStatuses.Active && !a.authUid;

export async function listExecutives(me: CurrentAccount) {
  const snap = await accounts().where('teamId', '==', me.teamId).where('role', '==', Roles.Executive).get();
  const now = Date.now();
  return snap.docs
    .map((d) => {
      const a = d.data();
      const open = a.openInvitationExpiresAtUtc as Timestamp | null;
      return {
        id: d.id,
        displayName: a.displayName as string,
        email: a.email as string,
        status: a.status as string,
        invitationExpiresAtUtc: open && open.toMillis() > now ? formatUtc(open) : null,
        needsNewLink: needsNewLink(a),
      };
    })
    .sort((x, y) => compareText(x.displayName, y.displayName) || compareText(x.id, y.id));
}

export async function provisionExecutive(me: CurrentAccount, body: Record<string, unknown>, req: Request) {
  const name = typeof body.displayName === 'string' ? body.displayName.trim() : '';
  const mail = typeof body.email === 'string' ? body.email.trim() : '';
  const errors: Record<string, string[]> = {};
  if (name.length === 0 || name.length > Limits.DisplayNameMax) errors.displayName = [`Enter a name of up to ${Limits.DisplayNameMax} characters.`];
  if (!isEmail(mail)) errors.email = ['Enter a valid work email address.'];
  if (Object.keys(errors).length > 0) throw Problems.validation(errors);

  const id = uuidv7();
  const emailKey = normalizeEmail(mail);
  const result = await db.runTransaction(async (tx) => {
    if ((await tx.get(emailKeyRef(emailKey))).exists) throw duplicateAccount();
    const now = nowTimestamp();
    const invitation = newActivation(tx, me.teamId, id, now);
    tx.create(emailKeyRef(emailKey), { accountId: id });
    tx.create(accounts().doc(id), {
      teamId: me.teamId, role: Roles.Executive, status: AccountStatuses.PendingActivation, displayName: name, email: mail, emailKey,
      createdAtUtc: now, activatedAtUtc: null, deactivatedAtUtc: null, authUid: null, openInvitationExpiresAtUtc: invitation.expiresAtUtc,
    });
    writeAudit(tx, me.teamId, me.id, id, AccessActions.ExecutiveProvisioned, now);
    return invitation;
  }).catch((error) => {
    if ((error as { code?: number }).code === 6) throw duplicateAccount(); // ALREADY_EXISTS on the email key
    throw error;
  });

  return {
    id, displayName: name, email: mail, status: AccountStatuses.PendingActivation,
    activationUrl: activationUrl(req, result.token), invitationExpiresAtUtc: formatUtc(result.expiresAtUtc),
  };
}

export async function reissueInvitation(me: CurrentAccount, executiveId: string, req: Request) {
  const result = await db.runTransaction(async (tx) => {
    const ref = accounts().doc(executiveId);
    const account = (await tx.get(ref)).data();
    if (!account || account.teamId !== me.teamId || account.role !== Roles.Executive) throw Problems.notFound();
    if (account.status !== AccountStatuses.PendingActivation && !needsNewLink(account)) {
      throw Problems.conflict('activation_reissue_ineligible', 'Only accounts waiting for activation can get a new link.');
    }
    const now = nowTimestamp();
    const applyInvalidation = await invalidateOpenActivations(tx, executiveId, now);
    applyInvalidation();
    const invitation = newActivation(tx, me.teamId, executiveId, now);
    tx.update(ref, { openInvitationExpiresAtUtc: invitation.expiresAtUtc });
    writeAudit(tx, me.teamId, me.id, executiveId, AccessActions.InvitationReissued, now);
    return invitation;
  });
  return { id: executiveId, activationUrl: activationUrl(req, result.token), invitationExpiresAtUtc: formatUtc(result.expiresAtUtc) };
}

/** Public: sets the password for an invited (or imported, credential-less) executive. Returns nothing on success (204). */
export async function redeem(body: Record<string, unknown>): Promise<void> {
  const token = typeof body.token === 'string' ? body.token : '';
  const password = typeof body.password === 'string' ? body.password : null;
  if (token.length === 0 || token.length > Limits.ActivationTokenMax) throw Problems.invalidActivation();
  // Check the password before touching the invitation, so a correctable mistake keeps the link usable.
  if (password === null || password.length < Limits.PasswordMin || password.length > Limits.PasswordMax) {
    throw Problems.field('password', `Use ${Limits.PasswordMin} to ${Limits.PasswordMax} characters.`);
  }

  const activationRef = activations().doc(tokenDigest(token));
  const claimId = uuidv7();

  // Step 1: claim the invitation. Only one request can hold an unexpired claim.
  const claimed = await db.runTransaction(async (tx) => {
    const activation = (await tx.get(activationRef)).data();
    if (!activation) throw Problems.invalidActivation();
    const accountRef = accounts().doc(activation.accountId);
    const account = (await tx.get(accountRef)).data();
    const now = Date.now();
    const open = !activation.consumedAtUtc && !activation.invalidatedAtUtc && (activation.expiresAtUtc as Timestamp).toMillis() > now;
    const claimLive = activation.claim && (activation.claim.expiresAtUtc as Timestamp).toMillis() > now;
    const eligible = account && account.role === Roles.Executive &&
      (account.status === AccountStatuses.PendingActivation || needsNewLink(account));
    if (!open || claimLive || !eligible) throw Problems.invalidActivation();
    tx.update(activationRef, { claim: { id: claimId, expiresAtUtc: Timestamp.fromMillis(now + CLAIM_MS) } });
    return { accountId: activation.accountId as string, email: account.email as string, displayName: account.displayName as string };
  });

  // Step 2: create or update the Firebase credential (uid = business account ID). Repeatable.
  try {
    await auth.updateUser(claimed.accountId, { email: claimed.email, password, displayName: claimed.displayName, disabled: false });
  } catch (error) {
    if ((error as { code?: string }).code !== 'auth/user-not-found') throw error;
    await auth.createUser({ uid: claimed.accountId, email: claimed.email, password, displayName: claimed.displayName, emailVerified: true });
  }

  // Step 3: commit access and audit, only if the claim is still ours and the account is still eligible.
  const committed = await db.runTransaction(async (tx) => {
    const activation = (await tx.get(activationRef)).data();
    const accountRef = accounts().doc(claimed.accountId);
    const account = (await tx.get(accountRef)).data();
    const stillOurs = activation && activation.claim?.id === claimId && !activation.consumedAtUtc && !activation.invalidatedAtUtc;
    const eligible = account && (account.status === AccountStatuses.PendingActivation || needsNewLink(account));
    if (!stillOurs || !eligible) return false;
    const now = nowTimestamp();
    const reactivation = account.status === AccountStatuses.Active;
    tx.update(activationRef, { consumedAtUtc: now, claim: null });
    tx.update(accountRef, {
      status: AccountStatuses.Active,
      authUid: claimed.accountId,
      openInvitationExpiresAtUtc: null,
      ...(reactivation ? {} : { activatedAtUtc: now }),
    });
    writeAudit(tx, account.teamId, claimed.accountId, claimed.accountId,
      reactivation ? AccessActions.AccountReactivated : AccessActions.AccountActivated, now);
    return true;
  });

  if (!committed) {
    // The account was deactivated or the link was replaced while activating: keep the credential unusable.
    await disableCredential(claimed.accountId);
    throw Problems.invalidActivation();
  }
}

export async function deactivateExecutive(me: CurrentAccount, executiveId: string): Promise<void> {
  const ref = accounts().doc(executiveId);
  const result = await db.runTransaction(async (tx) => {
    const account = (await tx.get(ref)).data();
    if (!account || account.teamId !== me.teamId || account.role !== Roles.Executive) throw Problems.notFound();
    if (account.status === AccountStatuses.Inactive) return { changed: false, authUid: account.authUid as string | null };
    const now = nowTimestamp();
    const applyInvalidation = await invalidateOpenActivations(tx, executiveId, now);
    applyInvalidation();
    tx.update(ref, { status: AccountStatuses.Inactive, deactivatedAtUtc: now, openInvitationExpiresAtUtc: null });
    writeAudit(tx, me.teamId, me.id, executiveId, AccessActions.ExecutiveDeactivated, now);
    return { changed: true, authUid: account.authUid as string | null };
  });
  // Re-applied on every call, so a repeat request completes an interrupted deactivation. Access is already denied by state.
  if (result.authUid) await disableCredential(result.authUid);
}

async function disableCredential(uid: string) {
  try {
    await auth.updateUser(uid, { disabled: true });
    await auth.revokeRefreshTokens(uid);
  } catch (error) {
    if ((error as { code?: string }).code !== 'auth/user-not-found') throw error;
  }
}

export function sessionView(account: CurrentAccount) {
  return { accountId: account.id, displayName: account.displayName, role: account.role, teamId: account.teamId, timeZone: account.timeZone };
}

const duplicateAccount = () => Problems.conflict('duplicate_account', 'An account with this email already exists.');

const collator = new Intl.Collator('en', { sensitivity: 'variant', numeric: false });
export const compareText = (a: string, b: string) => collator.compare(a, b) || (a < b ? -1 : a > b ? 1 : 0);