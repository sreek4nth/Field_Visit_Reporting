// Per-request account check (P01 CurrentAccount.RequireAccount, converted to Firebase).
// Role, team and state always come from server-owned Firestore data, never from the client or token claims.
import type { NextFunction, Request, Response } from 'express';
import { auth, db } from './firebase.js';
import { Problem, Problems } from './problems.js';
import { AccountStatuses, Collections, type Role } from './values.js';

export interface CurrentAccount {
  id: string;
  teamId: string;
  role: Role;
  displayName: string;
  timeZone: string;
}

declare module 'express-serve-static-core' {
  interface Request {
    account?: CurrentAccount;
  }
}

/** Resolves the caller. Throws 401 not_signed_in (no or invalid token) or session_ended (revoked, disabled or inactive). */
export async function resolveAccount(req: Request): Promise<CurrentAccount> {
  const header = req.get('authorization') ?? '';
  const token = header.startsWith('Bearer ') ? header.slice(7).trim() : '';
  if (!token) throw Problems.unauthenticated('not_signed_in');

  let uid: string;
  try {
    // checkRevoked: a deactivated account's existing ID tokens are refused.
    uid = (await auth.verifyIdToken(token, true)).uid;
  } catch (error) {
    const code = (error as { code?: string }).code ?? '';
    if (code === 'auth/id-token-revoked' || code === 'auth/user-disabled' || code === 'auth/user-not-found') {
      throw Problems.unauthenticated('session_ended');
    }
    throw Problems.unauthenticated('not_signed_in');
  }

  const accountSnap = await db.collection(Collections.Accounts).doc(uid).get();
  const account = accountSnap.data();
  if (!account || account.status !== AccountStatuses.Active || account.authUid !== uid) {
    // Deactivated, not yet activated, or changed after this session started.
    throw Problems.unauthenticated('session_ended');
  }
  const team = (await db.collection(Collections.Teams).doc(account.teamId).get()).data();
  if (!team) throw Problems.unauthenticated('session_ended');

  return { id: accountSnap.id, teamId: account.teamId, role: account.role, displayName: account.displayName, timeZone: team.timeZone };
}

/** Express middleware: requires an active account and, when given, one of the roles. */
export function requireAccount(...roles: Role[]) {
  return async (req: Request, _res: Response, next: NextFunction) => {
    try {
      const account = await resolveAccount(req);
      if (roles.length > 0 && !roles.includes(account.role)) throw Problems.forbidden();
      req.account = account;
      next();
    } catch (error) {
      next(error);
    }
  };
}

export function me(req: Request): CurrentAccount {
  if (!req.account) throw new Problem(500, 'server_error', 'requireAccount() is missing on this route.');
  return req.account;
}