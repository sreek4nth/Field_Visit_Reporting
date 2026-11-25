// HTTP adapter: the P03 `/api/v1` contract served by one Cloud Function behind Firebase Hosting rewrites.
// Paths, JSON bodies, status codes and Problem Details `code` values are unchanged (docs/P031_OPERATION_MAP.md).
import express, { type NextFunction, type Request, type Response } from 'express';
import { me, requireAccount } from './access.js';
import * as accounts from './accounts.js';
import { FieldValue, Timestamp } from 'firebase-admin/firestore';
import { db } from './firebase.js';
import { parseUuid, sha256Hex } from './ids.js';
import * as places from './places.js';
import { Problem, Problems, sendProblem } from './problems.js';
import * as reports from './reports.js';
import { Roles } from './values.js';
import * as visits from './visits.js';

type Handler = (req: Request, res: Response) => Promise<void>;
const route = (handler: Handler) => (req: Request, res: Response, next: NextFunction) => handler(req, res).catch(next);
const bodyOf = (req: Request): Record<string, unknown> => (req.body && typeof req.body === 'object' && !Array.isArray(req.body) ? req.body : {});

/** Route IDs must be UUIDs, otherwise 404 (as the P03 `{id:guid}` constraint). */
function idParam(req: Request): string {
  const id = parseUuid(req.params.id);
  if (!id) throw Problems.notFound();
  return id;
}

/**
 * Public activation endpoint limiter, shared by all function instances through Firestore (sign-in throttling is done by
 * Firebase Auth). One counter document per caller per minute; the IP is stored only as a hash.
 * Atomic increments instead of a transaction: a burst on one counter cannot abort with contention errors. Reading after
 * the increment can only over-count, never under-count. If the counter cannot be updated, the request is refused (fail closed).
 */
async function throttleRedeem(req: Request) {
  const limit = Number(process.env.CREDENTIAL_PERMITS_PER_MINUTE ?? 20);
  const ip = (req.get('x-forwarded-for') ?? req.ip ?? 'unknown').split(',')[0].trim();
  const window = Math.floor(Date.now() / 60_000);
  const ref = db.collection('rateLimits').doc(`redeem_${sha256Hex(ip).slice(0, 32)}_${window}`);
  let count: number;
  try {
    await ref.set({ count: FieldValue.increment(1), expiresAt: Timestamp.fromMillis((window + 2) * 60_000) }, { merge: true });
    count = ((await ref.get()).get('count') as number | undefined) ?? Number.MAX_SAFE_INTEGER;
  } catch {
    count = Number.MAX_SAFE_INTEGER;
  }
  if (count > limit) throw Problems.tooManyAttempts();
}
export function createApp() {
  const app = express();
  app.disable('x-powered-by');
  app.set('trust proxy', true);
  app.use(express.json({ limit: '64kb' }));
  app.use((_req, res, next) => {
    res.set('X-Content-Type-Options', 'nosniff');
    next();
  });

  app.get('/health', (_req, res) => {
    res.set('Cache-Control', 'no-store').type('text/plain').send('Healthy');
  });

  const api = express.Router();
  api.use((_req, res, next) => {
    res.set('Cache-Control', 'no-store'); // protected responses are never cached
    next();
  });

  api.get('/status', (_req, res) => {
    res.json({ service: 'field-visit', status: 'ready' });
  });

  // Session and activation
  api.get('/session', requireAccount(), route(async (req, res) => {
    res.json(accounts.sessionView(me(req)));
  }));
  api.post('/activations/redeem', route(async (req, res) => {
    await throttleRedeem(req);
    await accounts.redeem(bodyOf(req));
    res.status(204).end();
  }));

  // Places (both roles)
  api.get('/places', requireAccount(Roles.Owner, Roles.Executive), route(async (req, res) => {
    res.json(await places.searchPlaces(me(req), req.query.q));
  }));

  // Owner setup
  const owner = requireAccount(Roles.Owner);
  api.get('/admin/executives', owner, route(async (req, res) => {
    res.json(await accounts.listExecutives(me(req)));
  }));
  api.post('/admin/executives', owner, route(async (req, res) => {
    res.status(201).json(await accounts.provisionExecutive(me(req), bodyOf(req), req));
  }));
  api.post('/admin/executives/:id/activation', owner, route(async (req, res) => {
    res.json(await accounts.reissueInvitation(me(req), idParam(req), req));
  }));
  api.post('/admin/executives/:id/deactivate', owner, route(async (req, res) => {
    await accounts.deactivateExecutive(me(req), idParam(req));
    res.status(204).end();
  }));
  api.get('/admin/places', owner, route(async (req, res) => {
    res.json(await places.listAdminPlaces(me(req)));
  }));
  api.post('/admin/places', owner, route(async (req, res) => {
    res.status(201).json(await places.createPlace(me(req), bodyOf(req)));
  }));
  api.put('/admin/places/:id', owner, route(async (req, res) => {
    res.json(await places.updatePlace(me(req), idParam(req), bodyOf(req)));
  }));
  api.post('/admin/places/:id/deactivate', owner, route(async (req, res) => {
    await places.deactivatePlace(me(req), idParam(req));
    res.status(204).end();
  }));

  // Executive visits
  const executive = requireAccount(Roles.Executive);
  api.post('/visits', executive, route(async (req, res) => {
    const [status, body] = await visits.submitVisit(me(req), bodyOf(req));
    res.status(status).json(body);
  }));
  api.get('/visits/mine/today', executive, route(async (req, res) => {
    res.json(await visits.mineToday(me(req)));
  }));

  // Owner reports. "/export" is registered before "/:id".
  api.get('/reports/visits', owner, route(async (req, res) => {
    const filter = await reports.parseFilter(me(req), req.query);
    const { page, pageSize } = reports.readPaging(req.query);
    res.json(await reports.report(filter, page, pageSize));
  }));
  api.get('/reports/visits/export', owner, route(async (req, res) => {
    const filter = await reports.parseFilter(me(req), req.query);
    const { fileName, content } = await reports.exportCsv(filter);
    res.status(200)
      .set('Content-Type', 'text/csv; charset=utf-8')
      .set('Content-Disposition', `attachment; filename=${fileName}; filename*=UTF-8''${encodeURIComponent(fileName)}`)
      .send(content);
  }));
  api.get('/reports/visits/:id', owner, route(async (req, res) => {
    res.json(await reports.detail(me(req), idParam(req)));
  }));

  api.use((_req, _res, next) => next(Problems.notFound()));
  app.use('/api/v1', api);
  app.use((_req, _res, next) => next(Problems.notFound()));

  // Errors → Problem Details. Unexpected errors are logged and returned without detail.
  app.use((error: unknown, _req: Request, res: Response, _next: NextFunction) => {
    if (error instanceof Problem) {
      sendProblem(res, error);
      return;
    }
    const status = (error as { status?: number; type?: string }).status;
    if (status === 400 && (error as { type?: string }).type === 'entity.parse.failed') {
      sendProblem(res, Problems.field('body', 'The request body is not valid JSON.'));
      return;
    }
    if (status === 413) {
      sendProblem(res, new Problem(413, 'request_too_large', 'The request is too large.'));
      return;
    }
    console.error('Unhandled error', error);
    res.set('Cache-Control', 'no-store');
    sendProblem(res, new Problem(500, 'server_error', 'Something went wrong. Try again.'));
  });

  return app;
}