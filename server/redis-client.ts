import net from 'node:net';
import tls from 'node:tls';

export type RespValue = string | number | Buffer | null | RespValue[];

export class RedisError extends Error {
  constructor(message: string, public readonly code: 'REDIS_UNAVAILABLE' | 'REDIS_TIMEOUT' | 'REDIS_PROTOCOL' | 'REDIS_QUEUE_FULL' | 'REDIS_REPLY_ERROR' = 'REDIS_UNAVAILABLE') {
    super(message);
    this.name = 'RedisError';
  }
}

export interface RedisClientOptions {
  url: string;
  username?: string;
  password?: string;
  commandTimeoutMs?: number;
  connectTimeoutMs?: number;
  maxPendingCommands?: number;
  baseReconnectMs?: number;
  maxReconnectMs?: number;
  enabled?: boolean;
}

export interface RedisLatencyStats {
  count: number;
  p50Ms: number | null;
  p95Ms: number | null;
}

export interface RedisClientStats {
  enabled: boolean;
  connected: boolean;
  ready: boolean;
  pending: number;
  commands: number;
  errors: number;
  timeouts: number;
  reconnects: number;
  latencyMs: RedisLatencyStats;
}

const SAMPLE_CAPACITY = 512;
const CRLF = Buffer.from('\r\n');

function encodeCommand(args: (string | Buffer)[]): Buffer {
  const parts: Buffer[] = [Buffer.from(`*${args.length}\r\n`, 'ascii')];
  for (const arg of args) {
    const buf = Buffer.isBuffer(arg) ? arg : Buffer.from(arg, 'utf8');
    parts.push(Buffer.from(`$${buf.length}\r\n`, 'ascii'), buf, CRLF);
  }
  return Buffer.concat(parts);
}

interface ParseResult {
  value: RespValue;
  bytes: number;
}

// Strict, binary-safe incremental RESP2 parser. Returns undefined when more bytes are needed.
export function parseRespFrame(buf: Buffer, offset = 0): ParseResult | undefined {
  if (offset >= buf.length) return undefined;
  const prefix = buf[offset];
  const lineEnd = buf.indexOf('\r\n', offset + 1);
  if (lineEnd === -1) return undefined;
  const header = buf.subarray(offset + 1, lineEnd).toString('utf8');
  const next = lineEnd + 2;

  if (prefix === 0x2b) { // '+'
    return { value: header, bytes: next - offset };
  }
  if (prefix === 0x2d) { // '-'
    return { value: new RedisReplyMarker(header) as unknown as RespValue, bytes: next - offset };
  }
  if (prefix === 0x3a) { // ':'
    const num = Number(header);
    if (!Number.isSafeInteger(num)) throw new RedisError('Invalid RESP integer reply.', 'REDIS_PROTOCOL');
    return { value: num, bytes: next - offset };
  }
  if (prefix === 0x24) { // '$'
    const len = Number(header);
    if (!Number.isInteger(len) || len < -1 || len > 16 * 1024 * 1024) {
      throw new RedisError('Invalid RESP bulk length.', 'REDIS_PROTOCOL');
    }
    if (len === -1) return { value: null, bytes: next - offset };
    const end = next + len;
    if (buf.length < end + 2) return undefined;
    if (buf[end] !== 0x0d || buf[end + 1] !== 0x0a) {
      throw new RedisError('Malformed RESP bulk terminator.', 'REDIS_PROTOCOL');
    }
    const copy = Buffer.allocUnsafe(len);
    buf.copy(copy, 0, next, end);
    return { value: copy, bytes: end + 2 - offset };
  }
  if (prefix === 0x2a) { // '*'
    const count = Number(header);
    if (!Number.isInteger(count) || count < -1 || count > 100_000) {
      throw new RedisError('Invalid RESP array length.', 'REDIS_PROTOCOL');
    }
    if (count === -1) return { value: null, bytes: next - offset };
    const items: RespValue[] = [];
    let cursor = next;
    for (let i = 0; i < count; i++) {
      const child = parseRespFrame(buf, cursor);
      if (!child) return undefined;
      items.push(child.value);
      cursor += child.bytes;
    }
    return { value: items, bytes: cursor - offset };
  }
  throw new RedisError(`Unsupported RESP prefix: 0x${prefix.toString(16)}.`, 'REDIS_PROTOCOL');
}

class RedisReplyMarker {
  constructor(public readonly message: string) {}
}

class LatencyWindow {
  private readonly samples: number[] = [];
  private cursor = 0;

  push(ms: number) {
    if (!Number.isFinite(ms) || ms < 0) return;
    if (this.samples.length < SAMPLE_CAPACITY) this.samples.push(ms);
    else {
      this.samples[this.cursor] = ms;
      this.cursor = (this.cursor + 1) % SAMPLE_CAPACITY;
    }
  }

  stats(): RedisLatencyStats {
    if (!this.samples.length) return { count: 0, p50Ms: null, p95Ms: null };
    const sorted = [...this.samples].sort((a, b) => a - b);
    const p = (q: number) => Math.round(sorted[Math.max(0, Math.ceil(sorted.length * q) - 1)] * 100) / 100;
    return { count: sorted.length, p50Ms: p(0.5), p95Ms: p(0.95) };
  }
}

interface PendingCommand {
  startedAt: number;
  timer: NodeJS.Timeout;
  resolve: (value: RespValue) => void;
  reject: (err: RedisError) => void;
}

export class RedisClient {
  readonly enabled: boolean;
  private readonly host: string;
  private readonly port: number;
  private readonly useTls: boolean;
  private readonly username?: string;
  private readonly password?: string;
  private readonly dbIndex: number;
  private readonly commandTimeoutMs: number;
  private readonly connectTimeoutMs: number;
  private readonly maxPendingCommands: number;
  private readonly baseReconnectMs: number;
  private readonly maxReconnectMs: number;

  private socket?: net.Socket | tls.TLSSocket;
  private connectPromise?: Promise<void>;
  private reconnectTimer?: NodeJS.Timeout;
  private reconnectAttempt = 0;
  private recvBuf: Buffer = Buffer.alloc(0);
  private pending: PendingCommand[] = [];
  private connected = false;
  private ready = false;
  private closing = false;

  private commands = 0;
  private errors = 0;
  private timeouts = 0;
  private reconnects = 0;
  private readonly latency = new LatencyWindow();

  constructor(options: RedisClientOptions) {
    this.enabled = options.enabled ?? true;
    const parsed = new URL(options.url);
    if (parsed.protocol !== 'redis:' && parsed.protocol !== 'rediss:') {
      throw new Error('REDIS_URL must use redis:// or rediss://');
    }
    this.useTls = parsed.protocol === 'rediss:';
    this.host = parsed.hostname;
    this.port = parsed.port ? Number(parsed.port) : (this.useTls ? 6380 : 6379);
    const urlUser = parsed.username ? decodeURIComponent(parsed.username) : undefined;
    const urlPass = parsed.password ? decodeURIComponent(parsed.password) : undefined;
    this.username = options.username?.trim() || urlUser || undefined;
    this.password = options.password?.trim() || urlPass || undefined;
    const dbPath = parsed.pathname.replace(/^\/+/, '');
    this.dbIndex = dbPath ? Number(dbPath) : 0;
    if (!Number.isInteger(this.dbIndex) || this.dbIndex < 0 || this.dbIndex > 15) {
      throw new Error('Invalid Redis database index.');
    }
    this.commandTimeoutMs = options.commandTimeoutMs ?? 100;
    this.connectTimeoutMs = options.connectTimeoutMs ?? 500;
    this.maxPendingCommands = options.maxPendingCommands ?? 64;
    this.baseReconnectMs = options.baseReconnectMs ?? 200;
    this.maxReconnectMs = options.maxReconnectMs ?? 10_000;
  }

  isReady() { return this.enabled && !this.closing && this.ready && Boolean(this.socket && !this.socket.destroyed); }

  async connect(): Promise<boolean> {
    if (!this.enabled || this.closing) return false;
    if (this.isReady()) return true;
    try {
      await this.ensureConnected();
      return this.isReady();
    } catch {
      return false;
    }
  }

  private scheduleReconnect() {
    if (this.closing || !this.enabled || this.reconnectTimer) return;
    const exp = Math.min(this.maxReconnectMs, this.baseReconnectMs * 2 ** Math.min(this.reconnectAttempt, 6));
    const jitter = Math.floor(Math.random() * Math.min(250, exp * 0.25));
    const waitMs = exp + jitter;
    this.reconnectAttempt++;
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = undefined;
      if (this.closing || this.isReady()) return;
      this.reconnects++;
      void this.ensureConnected().catch(() => undefined);
    }, waitMs);
    this.reconnectTimer.unref?.();
  }

  private failAllPending(err: RedisError) {
    const queued = this.pending;
    this.pending = [];
    for (const cmd of queued) {
      clearTimeout(cmd.timer);
      cmd.reject(err);
    }
  }

  private teardownSocket(err?: RedisError) {
    const sock = this.socket;
    this.socket = undefined;
    this.connected = false;
    this.ready = false;
    this.recvBuf = Buffer.alloc(0);
    if (sock && !sock.destroyed) sock.destroy();
    this.failAllPending(err ?? new RedisError('Redis connection closed.', 'REDIS_UNAVAILABLE'));
    if (!this.closing) this.scheduleReconnect();
  }

  private ensureConnected(): Promise<void> {
    if (this.isReady()) return Promise.resolve();
    if (this.connectPromise) return this.connectPromise;

    this.connectPromise = new Promise<void>((resolve, reject) => {
      let settled = false;
      const done = (err?: Error) => {
        if (settled) return;
        settled = true;
        clearTimeout(connectTimer);
        this.connectPromise = undefined;
        if (err) reject(err);
        else resolve();
      };

      const sock = this.useTls
        ? tls.connect({ host: this.host, port: this.port, servername: this.host })
        : net.createConnection({ host: this.host, port: this.port });
      sock.setNoDelay(true);
      this.socket = sock;

      const connectTimer = setTimeout(() => {
        const err = new RedisError('Redis connection timed out.', 'REDIS_TIMEOUT');
        this.timeouts++;
        this.errors++;
        this.teardownSocket(err);
        done(err);
      }, this.connectTimeoutMs);
      connectTimer.unref?.();

      const onData = (chunk: Buffer) => {
        this.recvBuf = this.recvBuf.length ? Buffer.concat([this.recvBuf, chunk]) : chunk;
        while (this.pending.length) {
          let frame: ParseResult | undefined;
          try {
            frame = parseRespFrame(this.recvBuf, 0);
          } catch (protoErr) {
            const err = protoErr instanceof RedisError ? protoErr : new RedisError('Redis protocol error.', 'REDIS_PROTOCOL');
            this.errors++;
            this.teardownSocket(err);
            done(err);
            return;
          }
          if (!frame) break;
          this.recvBuf = this.recvBuf.subarray(frame.bytes);
          const item = this.pending.shift()!;
          clearTimeout(item.timer);
          this.latency.push(performance.now() - item.startedAt);
          if (frame.value instanceof RedisReplyMarker) {
            this.errors++;
            item.reject(new RedisError(frame.value.message, 'REDIS_REPLY_ERROR'));
          } else {
            item.resolve(frame.value);
          }
        }
      };

      sock.on('data', onData);
      sock.on('error', () => {
        const err = new RedisError('Redis socket error.', 'REDIS_UNAVAILABLE');
        this.errors++;
        this.teardownSocket(err);
        done(err);
      });
      sock.on('close', () => {
        if (this.socket === sock) {
          this.teardownSocket(new RedisError('Redis socket closed.', 'REDIS_UNAVAILABLE'));
        }
        done(new RedisError('Redis socket closed.', 'REDIS_UNAVAILABLE'));
      });

      const onConnected = async () => {
        this.connected = true;
        try {
          if (this.password) {
            const authArgs = this.username ? ['AUTH', this.username, this.password] : ['AUTH', this.password];
            await this.sendRaw(authArgs, this.connectTimeoutMs);
          }
          if (this.dbIndex > 0) {
            await this.sendRaw(['SELECT', String(this.dbIndex)], this.connectTimeoutMs);
          }
          this.ready = true;
          this.reconnectAttempt = 0;
          done();
        } catch (err) {
          const redisErr = err instanceof RedisError ? err : new RedisError('Redis auth failed.', 'REDIS_UNAVAILABLE');
          this.teardownSocket(redisErr);
          done(redisErr);
        }
      };

      if (this.useTls) sock.once('secureConnect', () => void onConnected());
      else sock.once('connect', () => void onConnected());
    });
    return this.connectPromise;
  }

  private sendRaw(args: (string | Buffer)[], timeoutMs: number): Promise<RespValue> {
    const sock = this.socket;
    if (!sock || sock.destroyed) {
      return Promise.reject(new RedisError('Redis socket unavailable.', 'REDIS_UNAVAILABLE'));
    }
    if (this.pending.length >= this.maxPendingCommands) {
      this.errors++;
      return Promise.reject(new RedisError('Redis pending queue is full.', 'REDIS_QUEUE_FULL'));
    }
    this.commands++;
    return new Promise<RespValue>((resolve, reject) => {
      const startedAt = performance.now();
      const timer = setTimeout(() => {
        const idx = this.pending.indexOf(entry);
        if (idx !== -1) this.pending.splice(idx, 1);
        this.timeouts++;
        this.errors++;
        const err = new RedisError('Redis command timed out.', 'REDIS_TIMEOUT');
        // Fail fast and tear down the socket so responses never desync after a timeout.
        this.teardownSocket(err);
        reject(err);
      }, timeoutMs);
      timer.unref?.();
      const entry: PendingCommand = { startedAt, timer, resolve, reject };
      this.pending.push(entry);
      sock.write(encodeCommand(args), (writeErr) => {
        if (writeErr) {
          const idx = this.pending.indexOf(entry);
          if (idx !== -1) this.pending.splice(idx, 1);
          clearTimeout(timer);
          this.errors++;
          const err = new RedisError('Redis write failed.', 'REDIS_UNAVAILABLE');
          this.teardownSocket(err);
          reject(err);
        }
      });
    });
  }

  async command(...args: (string | Buffer)[]): Promise<RespValue> {
    if (!this.enabled || this.closing) {
      throw new RedisError('Redis client is disabled.', 'REDIS_UNAVAILABLE');
    }
    // Never queue request commands behind a stalled reconnect loop; fail fast and trigger bounded reconnect.
    if (!this.isReady()) {
      this.scheduleReconnect();
      throw new RedisError('Redis is temporarily unavailable.', 'REDIS_UNAVAILABLE');
    }
    return this.sendRaw(args, this.commandTimeoutMs);
  }

  async getBuffer(key: string): Promise<Buffer | null> {
    const reply = await this.command('GET', key);
    if (reply === null) return null;
    if (Buffer.isBuffer(reply)) return reply;
    throw new RedisError('Unexpected non-bulk GET reply.', 'REDIS_PROTOCOL');
  }

  async getString(key: string): Promise<string | null> {
    const buf = await this.getBuffer(key);
    return buf === null ? null : buf.toString('utf8');
  }

  async setBuffer(key: string, value: Buffer, ttlMs: number, nx = false): Promise<boolean> {
    const args: (string | Buffer)[] = ['SET', key, value, 'PX', String(Math.max(1, Math.trunc(ttlMs)))];
    if (nx) args.push('NX');
    const reply = await this.command(...args);
    return reply === 'OK';
  }

  async setString(key: string, value: string, ttlMs: number, nx = false): Promise<boolean> {
    return this.setBuffer(key, Buffer.from(value, 'utf8'), ttlMs, nx);
  }

  async incr(key: string): Promise<number> {
    const reply = await this.command('INCR', key);
    if (typeof reply === 'number') return reply;
    throw new RedisError('Unexpected INCR reply.', 'REDIS_PROTOCOL');
  }

  async eval(script: string, keys: string[], args: (string | Buffer)[]): Promise<RespValue> {
    return this.command('EVAL', script, String(keys.length), ...keys, ...args);
  }

  async info(section: string): Promise<string> {
    const reply = await this.command('INFO', section);
    return Buffer.isBuffer(reply) ? reply.toString('utf8') : String(reply ?? '');
  }

  async ping(): Promise<boolean> {
    const reply = await this.command('PING');
    return reply === 'PONG' || (Buffer.isBuffer(reply) && reply.toString('utf8') === 'PONG');
  }

  async quit(): Promise<void> {
    this.closing = true;
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = undefined;
    }
    if (this.isReady()) {
      try {
        await this.sendRaw(['QUIT'], Math.min(500, this.commandTimeoutMs));
      } catch {
        // Ignore shutdown errors.
      }
    }
    this.teardownSocket(new RedisError('Redis client closed.', 'REDIS_UNAVAILABLE'));
  }

  getStats(): RedisClientStats {
    return {
      enabled: this.enabled,
      connected: this.connected,
      ready: this.isReady(),
      pending: this.pending.length,
      commands: this.commands,
      errors: this.errors,
      timeouts: this.timeouts,
      reconnects: this.reconnects,
      latencyMs: this.latency.stats(),
    };
  }
}