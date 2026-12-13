/**
 * Minimal JSON-RPC client for the Pharos Atlantic public endpoint.
 *
 * - raw `fetch` (no typed wrapper that could drop non-standard fields such as `payer`);
 * - a sliding-window limiter (the public endpoint allows 500 requests / 5 min);
 * - bounded retry on HTTP 429 / transient network errors;
 * - `cacheDir`: every block-pinned request/response pair is appended to `<cacheDir>/requests.jsonl`;
 * - `replay`: answer ONLY from that file; any miss throws ReplayMiss (fail CLOSED, never a live fallback).
 */
import { createHash } from 'node:crypto';
import { appendFileSync, existsSync, mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

export const DEFAULT_RPC_URL = 'https://atlantic.dplabs-internal.com';
export const PUBLIC_RPC_LIMIT = { requests: 500, windowMs: 5 * 60 * 1000 };

export class RpcError extends Error {
  constructor(public readonly code: number, message: string, public readonly data?: unknown) {
    super(message);
    this.name = 'RpcError';
  }
}

class NonRetryable extends Error {}

export class ReplayMiss extends Error {
  constructor(public readonly misses: { method: string; params: unknown[] }[]) {
    super(`replay miss: ${misses.length} request(s) not in the cache (replay fails closed, no live fallback)`);
    this.name = 'ReplayMiss';
  }
}

export class UnpinnedRequest extends Error {
  constructor(method: string) {
    super(`${method}: the answer depends on the current head (moving tag, omitted block parameter or head-dependent method); it cannot be cached or replayed`);
    this.name = 'UnpinnedRequest';
  }
}

export interface RpcOptions {
  url?: string;
  cacheDir?: string;
  replay?: boolean;
  /** requests allowed per window; default is a margin under the public cap */
  maxRequests?: number;
  windowMs?: number;
  maxRetries?: number;
  /** per-request abort timeout in ms (default 30000) */
  timeoutMs?: number;
  fetchImpl?: typeof fetch;
  sleep?: (ms: number) => Promise<void>;
  now?: () => number;
}

export interface RpcStats {
  liveRequests: number;
  cacheHits: number;
  retries: number;
}

const MOVING_TAGS = new Set(['latest', 'pending', 'safe', 'finalized', 'earliest']);

/** Methods whose answer depends on the current head no matter what the params say. */
const HEAD_DEPENDENT = new Set([
  'eth_blockNumber', 'eth_gasPrice', 'eth_maxPriorityFeePerGas', 'eth_feeHistory', 'eth_syncing',
  'eth_blobBaseFee', 'net_peerCount', 'web3_clientVersion',
]);

/** Index of the block parameter for state-reading methods; omitting it means "latest". */
const BLOCK_PARAM_INDEX: Record<string, number> = {
  eth_getBalance: 1, eth_getCode: 1, eth_getTransactionCount: 1, eth_getStorageAt: 2, eth_call: 1, eth_estimateGas: 1,
  eth_getBlockByNumber: 0,
};

function hasMovingTag(v: unknown): boolean {
  if (typeof v === 'string') return MOVING_TAGS.has(v);
  if (Array.isArray(v)) return v.some(hasMovingTag);
  if (v && typeof v === 'object') return Object.values(v).some(hasMovingTag);
  return false;
}

/** True when the request's answer can change with the head, so it can be neither cached nor replayed. */
export function isMoving(method: string, params: unknown[]): boolean {
  if (HEAD_DEPENDENT.has(method)) return true;
  const i = BLOCK_PARAM_INDEX[method];
  if (i !== undefined && params[i] === undefined) return true;
  return hasMovingTag(params);
}

/** A result that may legitimately change later (a tx or block not seen yet) is never cached. */
function isTransientNull(method: string, result: unknown): boolean {
  if (result === null) return ['eth_getTransactionByHash', 'eth_getTransactionReceipt', 'eth_getBlockByNumber', 'eth_getBlockByHash'].includes(method);
  // a pending tx (no inclusion block yet) is a moving answer too: caching it would report PENDING forever
  return method === 'eth_getTransactionByHash' && typeof result === 'object' && (result as { blockNumber?: unknown }).blockNumber == null;
}

/** Only deterministic reverts are cached; rate-limit / header-not-found style errors are not. */
function isDeterministicError(e: { code: number; message: string }): boolean {
  return e.code === 3 || /execution reverted/i.test(e.message);
}

/** Canonical JSON: object keys sorted, so the cache key does not depend on key order. */
export function canonicalJson(v: unknown): string {
  if (Array.isArray(v)) return `[${v.map(canonicalJson).join(',')}]`;
  if (v && typeof v === 'object') {
    const o = v as Record<string, unknown>;
    return `{${Object.keys(o).sort().map((k) => `${JSON.stringify(k)}:${canonicalJson(o[k])}`).join(',')}}`;
  }
  return JSON.stringify(v);
}

export function requestKey(method: string, params: unknown[]): string {
  return createHash('sha256').update(canonicalJson({ method, params })).digest('hex');
}

interface CacheLine {
  method: string;
  params: unknown[];
  response: { result?: unknown; error?: { code: number; message: string; data?: unknown } };
}

export class Rpc {
  readonly stats: RpcStats = { liveRequests: 0, cacheHits: 0, retries: 0 };
  readonly misses: { method: string; params: unknown[] }[] = [];
  private readonly url: string;
  private readonly cacheFile?: string;
  private readonly replay: boolean;
  private readonly cache = new Map<string, CacheLine>();
  private readonly stamps: number[] = [];
  private readonly max: number;
  private readonly windowMs: number;
  private readonly maxRetries: number;
  private readonly fetchImpl: typeof fetch;
  private readonly sleep: (ms: number) => Promise<void>;
  private readonly now: () => number;
  private nextId = 1;
  private readonly inflight = new Map<string, Promise<unknown>>();
  private readonly timeoutMs: number;

  constructor(opts: RpcOptions = {}) {
    this.url = opts.url ?? process.env.PHAROS_RPC_URL ?? DEFAULT_RPC_URL;
    this.replay = opts.replay ?? false;
    this.max = opts.maxRequests ?? 450;
    this.windowMs = opts.windowMs ?? PUBLIC_RPC_LIMIT.windowMs;
    this.maxRetries = opts.maxRetries ?? 4;
    this.timeoutMs = opts.timeoutMs ?? 30_000;
    this.fetchImpl = opts.fetchImpl ?? fetch;
    this.sleep = opts.sleep ?? ((ms) => new Promise((r) => setTimeout(r, ms)));
    this.now = opts.now ?? Date.now;
    if (opts.cacheDir) {
      this.cacheFile = join(opts.cacheDir, 'requests.jsonl');
      if (!this.replay) mkdirSync(opts.cacheDir, { recursive: true });
      if (existsSync(this.cacheFile)) {
        const lines = readFileSync(this.cacheFile, 'utf8').split('\n');
        lines.forEach((line, i) => {
          if (!line.trim()) return;
          try {
            const c = JSON.parse(line) as CacheLine;
            // a moving answer recorded by an older version (e.g. a pending tx) is never served: record refetches, replay misses
            if (!c.response?.error && isTransientNull(c.method, c.response?.result)) return;
            // the key is derived from method + params, never stored: a stored 64-hex field trips secret scanners
            this.cache.set(requestKey(c.method, c.params), c);
          } catch {
            // a crash mid-append can truncate only the LAST line; record mode skips it, replay refuses
            if (this.replay || i < lines.length - 2) throw new Error(`corrupt cache line ${i + 1} in ${this.cacheFile}`);
          }
        });
      } else if (this.replay) {
        throw new Error(`replay cache not found: ${this.cacheFile}`);
      }
    } else if (this.replay) {
      throw new Error('replay requires a cache directory');
    }
  }

  /** JSON-RPC call returning `result`; throws RpcError on a JSON-RPC error object. */
  async call<T = unknown>(method: string, params: unknown[] = [], opts: { unpinned?: boolean } = {}): Promise<T> {
    const key = requestKey(method, params);
    const pending = this.inflight.get(key);
    if (pending) return pending as Promise<T>;
    const p = this.callOnce<T>(method, params, opts, key);
    this.inflight.set(key, p);
    try {
      return await p;
    } finally {
      this.inflight.delete(key);
    }
  }

  private async callOnce<T>(method: string, params: unknown[], opts: { unpinned?: boolean }, key: string): Promise<T> {
    const moving = isMoving(method, params);
    if (moving && !opts.unpinned && (this.cacheFile || this.replay)) throw new UnpinnedRequest(method);
    const cacheable = !moving && !opts.unpinned && this.cacheFile !== undefined;
    if (cacheable) {
      const hit = this.cache.get(key);
      if (hit) {
        this.stats.cacheHits++;
        return unwrap<T>(hit.response);
      }
    }
    if (this.replay) {
      this.misses.push({ method, params });
      throw new ReplayMiss([{ method, params }]);
    }
    const response = await this.live(method, params);
    const storable = response.error ? isDeterministicError(response.error) : !isTransientNull(method, response.result);
    if (cacheable && storable) {
      const line: CacheLine = { method, params, response };
      this.cache.set(key, line);
      appendFileSync(this.cacheFile!, JSON.stringify(line) + '\n');
    }
    return unwrap<T>(response);
  }

  /** Wait until one more request fits in the sliding window. */
  private async throttle(): Promise<void> {
    for (;;) {
      const t = this.now();
      while (this.stamps.length && t - this.stamps[0]! >= this.windowMs) this.stamps.shift();
      if (this.stamps.length < this.max) {
        this.stamps.push(t);
        return;
      }
      await this.sleep(Math.max(50, this.windowMs - (t - this.stamps[0]!)));
    }
  }

  private async live(method: string, params: unknown[]): Promise<CacheLine['response']> {
    const body = JSON.stringify({ jsonrpc: '2.0', id: this.nextId++, method, params });
    let lastErr: unknown;
    for (let attempt = 0; attempt <= this.maxRetries; attempt++) {
      await this.throttle();
      this.stats.liveRequests++;
      try {
        const res = await this.fetchImpl(this.url, { method: 'POST', headers: { 'content-type': 'application/json' }, body, signal: AbortSignal.timeout(this.timeoutMs) });
        if (res.status === 429 || res.status >= 500) {
          lastErr = new Error(`HTTP ${res.status}`);
        } else {
          const text = await res.text();
          let json: { result?: unknown; error?: { code: number; message: string; data?: unknown } };
          try {
            json = JSON.parse(text);
          } catch {
            // a non-JSON body on a 4xx is a configuration problem, not a transient one: do not hammer the endpoint
            const err = new Error(`non-JSON response (HTTP ${res.status}): ${text.slice(0, 120)}`);
            if (res.status >= 400) throw new NonRetryable(err.message);
            throw err;
          }
          if (json.error === undefined && json.result === undefined) throw new Error('JSON-RPC response has neither result nor error');
          return json.error ? { error: json.error } : { result: json.result };
        }
      } catch (e) {
        if (e instanceof NonRetryable) throw new Error(`${method}: ${e.message}`);
        lastErr = e;
      }
      if (attempt < this.maxRetries) {
        this.stats.retries++;
        await this.sleep(1000 * 2 ** attempt);
      }
    }
    throw new Error(`${method}: gave up after ${this.maxRetries + 1} attempts (${(lastErr as Error)?.message ?? lastErr})`);
  }
}

function unwrap<T>(r: CacheLine['response']): T {
  if (r.error) throw new RpcError(r.error.code, r.error.message, r.error.data);
  return r.result as T;
}

/** `0x`-hex quantity for a block number or integer. */
export const hexQty = (n: number | bigint): string => `0x${BigInt(n).toString(16)}`;
