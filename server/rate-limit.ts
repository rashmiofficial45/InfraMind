import { createHash } from 'node:crypto';
import type { Request, RequestHandler } from 'express';
import { ipKeyGenerator } from 'express-rate-limit';
import type { RedisClient } from './redis-client.js';

// Atomic sliding-window counter (O(1) memory per key pair, smooths fixed-window boundary bursts).
// KEYS[1] = current window key, KEYS[2] = previous window key
// ARGV[1] = limit, ARGV[2] = windowMs, ARGV[3] = elapsedMsInCurrentWindow
const SLIDING_WINDOW_LUA = `
local curr = tonumber(redis.call('GET', KEYS[1]) or '0')
local prev = tonumber(redis.call('GET', KEYS[2]) or '0')
local limit = tonumber(ARGV[1])
local windowMs = tonumber(ARGV[2])
local elapsedMs = tonumber(ARGV[3])
local weight = (windowMs - elapsedMs) / windowMs
if weight < 0 then weight = 0 end
local estimate = prev * weight + curr
if estimate + 1 > limit then
  local remaining = windowMs - elapsedMs
  if prev > 0 then
    local needed = ((estimate + 1 - limit) / prev) * windowMs
    if needed > 0 and needed < remaining then remaining = math.ceil(needed) end
  end
  if remaining < 1000 then remaining = 1000 end
  return { 0, math.floor(estimate), math.ceil(remaining / 1000) }
end
local updated = redis.call('INCR', KEYS[1])
if updated == 1 then
  redis.call('PEXPIRE', KEYS[1], windowMs * 2)
end
local after = prev * weight + updated
local left = math.max(0, math.floor(limit - after))
return { 1, left, math.ceil((windowMs - elapsedMs) / 1000) }
`;

export interface RateLimitPolicy {
  name: string;
  limit: number;
  fallbackLimit: number;
  windowMs: number;
  message: string;
}

export interface RateLimitOutcome {
  allowed: boolean;
  remaining: number;
  retryAfterSeconds: number;
  limit: number;
  source: 'redis' | 'local';
}

export interface PolicyCounter {
  allowed: number;
  rejected: number;
  fallbackActivations: number;
}

export interface RateLimitStats {
  enabled: boolean;
  allowed: number;
  rejected: number;
  redisErrors: number;
  fallbackActivations: number;
  byPolicy: Record<string, PolicyCounter>;
}

const MAX_LOCAL_KEYS = 4096;

function hashSubject(subject: string): string {
  return createHash('sha256').update(subject).digest('hex').slice(0, 32);
}

interface LocalWindowEntry {
  curr: number;
  prev: number;
  windowId: number;
  expiresAt: number;
}

export class DistributedRateLimiter {
  private readonly local = new Map<string, LocalWindowEntry>();
  private allowed = 0;
  private rejected = 0;
  private redisErrors = 0;
  private fallbackActivations = 0;
  private readonly byPolicy = new Map<string, PolicyCounter>();

  constructor(private readonly client?: RedisClient) {}

  private policyStats(name: string): PolicyCounter {
    let entry = this.byPolicy.get(name);
    if (!entry) {
      entry = { allowed: 0, rejected: 0, fallbackActivations: 0 };
      this.byPolicy.set(name, entry);
    }
    return entry;
  }

  private checkLocal(policy: RateLimitPolicy, subjectHash: string, now: number, degraded = false): RateLimitOutcome {
    const windowId = Math.floor(now / policy.windowMs);
    const elapsedMs = now - windowId * policy.windowMs;
    const key = `${policy.name}:${subjectHash}`;
    const existing = this.local.get(key);
    let curr = 0;
    let prev = 0;
    if (existing) {
      if (existing.windowId === windowId) {
        curr = existing.curr;
        prev = existing.prev;
      } else if (existing.windowId === windowId - 1) {
        prev = existing.curr;
      }
      this.local.delete(key);
    } else if (this.local.size >= MAX_LOCAL_KEYS) {
      for (const [k, v] of this.local) {
        if (v.expiresAt <= now) this.local.delete(k);
        else break;
      }
      if (this.local.size >= MAX_LOCAL_KEYS) {
        const oldest = this.local.keys().next();
        if (!oldest.done) this.local.delete(oldest.value);
      }
    }
    const weight = Math.max(0, (policy.windowMs - elapsedMs) / policy.windowMs);
    const limit = degraded ? policy.fallbackLimit : policy.limit;
    const estimate = prev * weight + curr;
    if (estimate + 1 > limit) {
      this.local.set(key, { curr, prev, windowId, expiresAt: now + policy.windowMs * 2 });
      const retryAfterSeconds = Math.max(1, Math.ceil((policy.windowMs - elapsedMs) / 1000));
      return { allowed: false, remaining: 0, retryAfterSeconds, limit, source: 'local' };
    }
    curr += 1;
    this.local.set(key, { curr, prev, windowId, expiresAt: now + policy.windowMs * 2 });
    const remaining = Math.max(0, Math.floor(limit - (prev * weight + curr)));
    return {
      allowed: true,
      remaining,
      retryAfterSeconds: Math.max(1, Math.ceil((policy.windowMs - elapsedMs) / 1000)),
      limit,
      source: 'local',
    };
  }

  async check(policy: RateLimitPolicy, subject: string, now = Date.now()): Promise<RateLimitOutcome> {
    const subjectHash = hashSubject(subject);
    const stats = this.policyStats(policy.name);

    let outcome: RateLimitOutcome;
    if (this.client?.isReady()) {
      const windowId = Math.floor(now / policy.windowMs);
      const elapsedMs = now - windowId * policy.windowMs;
      const currKey = `im:v1:rl:${policy.name}:${subjectHash}:${windowId}`;
      const prevKey = `im:v1:rl:${policy.name}:${subjectHash}:${windowId - 1}`;
      try {
        const reply = await this.client.eval(
          SLIDING_WINDOW_LUA,
          [currKey, prevKey],
          [String(policy.limit), String(policy.windowMs), String(elapsedMs)],
        );
        if (Array.isArray(reply) && reply.length >= 3) {
          outcome = {
            allowed: Number(reply[0]) === 1,
            remaining: Number(reply[1]),
            retryAfterSeconds: Math.max(1, Number(reply[2])),
            limit: policy.limit,
            source: 'redis',
          };
        } else {
          throw new Error('Malformed sliding-window reply.');
        }
      } catch {
        this.redisErrors++;
        this.fallbackActivations++;
        stats.fallbackActivations++;
        outcome = this.checkLocal(policy, subjectHash, now, true);
      }
    } else if (this.client?.enabled) {
      this.fallbackActivations++;
      stats.fallbackActivations++;
      outcome = this.checkLocal(policy, subjectHash, now, true);
    } else {
      outcome = this.checkLocal(policy, subjectHash, now, false);
    }

    if (outcome.allowed) {
      this.allowed++;
      stats.allowed++;
    } else {
      this.rejected++;
      stats.rejected++;
    }
    return outcome;
  }

  middleware(policy: RateLimitPolicy, keyFor?: (req: Request) => string): RequestHandler {
    return async (req, res, next) => {
      // Rely strictly on Express req.ip (configured via INFRAMIND_TRUSTED_PROXY), never raw forwarding headers.
      const subject = keyFor
        ? keyFor(req)
        : req.account
          ? `account:${req.account._id}`
          : `ip:${ipKeyGenerator(req.ip ?? req.socket.remoteAddress ?? 'unknown')}`;
      const outcome = await this.check(policy, subject);
      res.setHeader('RateLimit-Limit', String(outcome.limit));
      res.setHeader('RateLimit-Remaining', String(outcome.remaining));
      res.setHeader('RateLimit-Reset', String(outcome.retryAfterSeconds));
      res.setHeader('X-RateLimit-Source', outcome.source);
      if (!outcome.allowed) {
        res.setHeader('Retry-After', String(outcome.retryAfterSeconds));
        res.status(429).json({
          error: policy.message,
          code: 'RATE_LIMITED',
          retryAfter: outcome.retryAfterSeconds,
        });
        return;
      }
      next();
    };
  }

  getStats(): RateLimitStats {
    const byPolicy: Record<string, PolicyCounter> = {};
    for (const [name, c] of this.byPolicy) {
      byPolicy[name] = { ...c };
    }
    return {
      enabled: Boolean(this.client?.enabled),
      allowed: this.allowed,
      rejected: this.rejected,
      redisErrors: this.redisErrors,
      fallbackActivations: this.fallbackActivations,
      byPolicy,
    };
  }
}

export function ipSubject(req: Request): string {
  return `ip:${ipKeyGenerator(req.ip ?? req.socket.remoteAddress ?? 'unknown')}`;
}