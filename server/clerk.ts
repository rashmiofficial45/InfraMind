import { createHash } from 'node:crypto';
import { createRemoteJWKSet, jwtVerify } from 'jose';
import type { JWTVerifyGetKey } from 'jose';
import type { RequestHandler } from 'express';
import type { Account } from '../shared/contracts.js';
import { HttpError } from './config.js';

declare global {
  namespace Express {
    interface Request { visitor?: Account }
  }
}

export function clerkConfig(key?: string, origin?: string) {
  if (!key) return;
  const match = /^pk_(test|live)_([A-Za-z0-9_-]+)$/.exec(key);
  // Derive the issuer from the configured environment key so a token cannot direct key discovery
  // to a different host.
  const domain = match && Buffer.from(match[2], 'base64url').toString();
  if (!domain || !/^[a-z0-9.-]+\$$/.test(domain) || (origin ? match[1] !== 'live' : match[1] !== 'test')) {
    throw new Error('Use a valid Clerk publishable key for this environment.');
  }
  return { key, issuer: 'https://' + domain.slice(0, -1), origins: origin ? [origin] :
    ['http://localhost:5173', 'http://127.0.0.1:5173', 'http://127.0.0.1:3001'] };
}

type Settings = NonNullable<ReturnType<typeof clerkConfig>>;

// A provider identity never inherits a local user's permissions, even with the same email.
export function clerkAuth(settings: Settings, keys: JWTVerifyGetKey =
  createRemoteJWKSet(new URL(settings.issuer + '/.well-known/jwks.json'))): RequestHandler {
  return async (req, _res, next) => {
    const header = req.get('authorization');
    if (!header) return next();
    try {
      if (!header.startsWith('Bearer ')) throw new Error();
      const { payload } = await jwtVerify(header.slice(7), keys, {
        algorithms: ['RS256'], issuer: settings.issuer, requiredClaims: ['exp', 'iat', 'sub', 'sid', 'azp'],
      });
      // The issuer can serve several frontends. Require the token’s authorized party to be one of
      // this deployment’s origins.
      if (!settings.origins.includes(String(payload.azp)) || !payload.sub?.startsWith('user_')
        || typeof payload.sid !== 'string' || !payload.sid.startsWith('sess_') || payload.sts === 'pending') throw new Error();
      // A subject is unique within its issuer. Include both to keep personal workspaces separate
      // across identity providers while fitting the existing ObjectId fields.
      const id = createHash('sha256').update(settings.issuer + '/' + payload.sub).digest('hex').slice(0, 24);
      req.visitor = { _id: id, role: 'guest', email: 'Personal workspace' };
    } catch {
      throw new HttpError(401, 'Your sign-in could not be verified. Please sign in again.');
    }
    next();
  };
}

// New team endpoints stay private by default. Routes allowed here still need to check ownership of
// the requested space or conversation.
export const visitorBoundary: RequestHandler = (req, _res, next) => {
  if (!req.visitor) return next();
  const path = req.path;
  const files = /^\/spaces\/[a-f0-9]{24}\/files$/i.test(path);
  if ((['GET', 'POST'].includes(req.method) && (path === '/spaces' || files))
    || (req.method === 'GET' && /^\/spaces\/[a-f0-9]{24}\/files\/(?:progress|[a-f0-9]{24}\/status)$/i.test(path))
    || (['PATCH', 'DELETE'].includes(req.method) && /^\/spaces\/[a-f0-9]{24}$/i.test(path))
    || (req.method === 'DELETE' && /^\/spaces\/[a-f0-9]{24}\/files\/[a-f0-9]{24}$/i.test(path))
    || (req.method === 'POST' && /^\/spaces\/[a-f0-9]{24}\/files\/[a-f0-9]{24}\/(?:reindex|retry|cancel)$/i.test(path))
    || (req.method === 'POST' && path === '/retrieve' && req.body?.spaceId)) return next();
  const ownChat = /^\/conversations\/[a-f0-9]{24}$/i.test(path);
  if ((req.method === 'GET' && (ownChat || ['/health', '/conversations', '/auth/session'].includes(path)))
    || (ownChat && (req.method === 'DELETE' || req.method === 'PATCH'))
    || (req.method === 'POST' && path === '/chat' && !req.body?.incidentId)
    || (req.method === 'POST' && path === '/chat/cancel')) return next();
  throw new HttpError(403, 'This action requires a private workspace account.');
};
