import { createHash, randomBytes, scrypt as derive, timingSafeEqual } from 'node:crypto';
import { promisify } from 'node:util';
import { Router } from 'express';
import type { Request, RequestHandler } from 'express';
import { ipKeyGenerator } from 'express-rate-limit';
import { z } from 'zod';
import type { Account, Role } from '../shared/contracts.js';
import { HttpError, objectId, parse } from './config.js';
import { Session, User } from './models.js';
import { DistributedRateLimiter, type RateLimitPolicy } from './rate-limit.js';

const scrypt = promisify(derive);
const cookieName = 'inframind_session';
const lifetime = 12 * 60 * 60 * 1000;
const emailSchema = z.email().trim().max(254).transform(email => email.toLowerCase());
const passwordSchema = z.string().min(12).max(256);
const credentials = z.object({ email: emailSchema, password: passwordSchema });

async function passwordHash(password: string, salt = randomBytes(16).toString('hex')) {
  const key = await scrypt(password, salt, 64) as Buffer;
  return `${salt}:${key.toString('hex')}`;
}

async function matches(password: string, hash?: string) {
  // Do the expensive hash even for a missing account so a failed lookup has no cheap early exit.
  const candidate = await passwordHash(password, hash?.split(':')[0] ?? '0'.repeat(32));
  if (!hash) return false;
  const expected = Buffer.from(hash);
  const actual = Buffer.from(candidate);
  return expected.length === actual.length && timingSafeEqual(expected, actual);
}

export async function bootstrapAdmin(env = process.env) {
  const { INFRAMIND_ADMIN_EMAIL: email, INFRAMIND_ADMIN_PASSWORD: password } = env;
  if (!email && !password) return;
  // Bootstrap only an empty admin set. A restart with stale environment values must leave existing
  // credentials alone.
  if (await User.exists({ role: 'admin' })) return;
  const admin = parse(credentials, { email, password });
  await User.create({ email: admin.email, passwordHash: await passwordHash(admin.password), role: 'admin' });
}

const digest = (token: string) => createHash('sha256').update(token).digest('hex');
const fromCookie = (req: Request) =>
  new RegExp(`(?:^|;\\s*)${cookieName}=([a-f0-9]{64})(?:;|$)`).exec(req.get('cookie') || '')?.[1];

declare global {
  namespace Express {
    interface Request {
      account?: Account;
    }
  }
}

export function account(req: Request): Account {
  if (!req.account) throw new HttpError(401, 'Sign in to continue.');
  return req.account;
}

export async function authenticate(req: Request): Promise<Account> {
  if (req.visitor) return req.visitor;
  const token = fromCookie(req);
  if (!token) throw new HttpError(401, 'Sign in to continue.');
  // MongoDB removes expired records asynchronously. Enforce expiry on each request and read the
  // current account so role changes and disabling take effect immediately.
  const session = await Session.findOne({ digest: digest(token), expiresAt: { $gt: new Date() } }).lean();
  const user = session && await User.findOne({ _id: session.userId, disabled: { $ne: true } }).select('email role').lean();
  if (!user) throw new HttpError(401, 'Your session expired. Sign in to continue.');
  return { _id: user._id.toString(), email: user.email, role: user.role };
}

export const requireAccount: RequestHandler = async (req, _res, next) => {
  req.account = await authenticate(req);
  next();
};

export const allow = (...roles: Role[]): RequestHandler => (req, _res, next) => {
  if (!roles.includes(account(req).role)) throw new HttpError(403, 'Your account does not have access to this action.');
  next();
};

let activeRateLimiter = new DistributedRateLimiter();
export function setActiveRateLimiter(limiter: DistributedRateLimiter) {
  activeRateLimiter = limiter;
}
export function getActiveRateLimiter() {
  return activeRateLimiter;
}

export const throttle = (
  limit: number,
  message: string,
  windowMs = 60_000,
  policyName?: string,
  fallbackLimit?: number,
  keyFor?: (req: Request) => string,
): RequestHandler => {
  const policy: RateLimitPolicy = {
    name: policyName ?? `limit_${limit}_${windowMs}`,
    limit,
    fallbackLimit: fallbackLimit ?? Math.max(1, Math.ceil(limit / 2)),
    windowMs,
    message,
  };
  return (req, res, next) => {
    const key = keyFor
      ? keyFor(req)
      : req.account
        ? `account:${req.account._id}`
        : `ip:${ipKeyGenerator(req.ip ?? req.socket.remoteAddress ?? 'unknown')}`;
    return activeRateLimiter.middleware(policy, () => key)(req, res, next);
  };
};

export function authRoutes(secure: boolean) {
  const router = Router();
  const options = { httpOnly: true, sameSite: 'strict' as const, secure, path: '/' };

  router.post('/login', throttle(8, 'Too many sign-in attempts. Try again later.', 10 * 60_000, 'login', 4), async (req, res) => {
    const { email, password } = parse(z.object({ email: emailSchema, password: z.string().min(1).max(256) }), req.body);
    const user = await User.findOne({ email }).lean();
    if (!(await matches(password, user?.passwordHash)) || !user || user.disabled) {
      throw new HttpError(401, 'Email or password is incorrect.');
    }
    // Rotate the browser’s session on login without signing the user out on other devices.
    const previous = fromCookie(req);
    if (previous) await Session.deleteOne({ digest: digest(previous) });
    const token = randomBytes(32).toString('hex');
    await Session.create({ userId: user._id, digest: digest(token), expiresAt: new Date(Date.now() + lifetime) });
    res.cookie(cookieName, token, { ...options, maxAge: lifetime });
    res.json({ _id: user._id, email: user.email, role: user.role });
  });

  router.get('/session', requireAccount, (req, res) => { res.json(account(req)); });
  router.post('/logout', async (req, res) => {
    const token = fromCookie(req);
    if (token) await Session.deleteOne({ digest: digest(token) });
    res.clearCookie(cookieName, options).sendStatus(204);
  });
  return router;
}

export const adminRoutes = Router();
adminRoutes.use(allow('admin'));
adminRoutes.get('/users', async (_req, res) => {
  res.json(await User.find().select('email role disabled').sort({ email: 1 }).lean());
});
adminRoutes.post('/users', async (req, res) => {
  const { email, password, role } = parse(credentials.extend({ role: z.enum(['operator', 'viewer']) }), req.body);
  const user = await User.create({ email, passwordHash: await passwordHash(password), role });
  res.status(201).json({ _id: user._id, email: user.email, role: user.role, disabled: false });
});
adminRoutes.patch('/users/:id', async (req, res) => {
  const id = parse(objectId, req.params.id);
  const { role, disabled } = parse(z.object({ role: z.enum(['operator', 'viewer']), disabled: z.boolean() }), req.body);
  // Keep the admin exclusion in the write predicate so it still applies if the target role changes
  // during the request.
  const user = await User.findOneAndUpdate({ _id: id, role: { $ne: 'admin' } }, { role, disabled }, { returnDocument: 'after' })
    .select('email role disabled').lean();
  if (!user) throw new HttpError(404, 'Managed account not found.');
  // Re-enabling an account must not revive cookies issued before it was disabled.
  if (disabled) await Session.deleteMany({ userId: id });
  res.json(user);
});
