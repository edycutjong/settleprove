import { appendFileSync, mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, it, expect } from 'vitest';
import { Rpc, RpcError, ReplayMiss, UnpinnedRequest, canonicalJson, isMoving, requestKey } from '../src/rpc.js';

function fakeFetch(handler: (body: { method: string; params: unknown[]; id: number }) => { status?: number; json?: unknown }) {
  const calls: { method: string; params: unknown[] }[] = [];
  const f = (async (_url: unknown, init: { body: string }) => {
    const b = JSON.parse(init.body);
    calls.push({ method: b.method, params: b.params });
    const r = handler(b);
    return { status: r.status ?? 200, text: async () => JSON.stringify(r.json ?? { jsonrpc: '2.0', id: b.id, result: '0x1' }) };
  }) as unknown as typeof fetch;
  return { f, calls };
}
const noSleep = async () => {};

describe('Rpc', () => {
  it('canonical key ignores object key order', () => {
    expect(canonicalJson({ b: 1, a: [2, { d: 1, c: 2 }] })).toBe('{"a":[2,{"c":2,"d":1}],"b":1}');
    expect(requestKey('m', [{ x: 1, y: 2 }])).toBe(requestKey('m', [{ y: 2, x: 1 }]));
  });
  it('records pinned requests, then replays them with zero live calls', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'sp-rpc-'));
    const { f, calls } = fakeFetch(() => ({}));
    const live = new Rpc({ cacheDir: dir, fetchImpl: f, sleep: noSleep });
    expect(await live.call('eth_getBalance', ['0xabc', '0x10'])).toBe('0x1');
    expect(await live.call('eth_getBalance', ['0xabc', '0x10'])).toBe('0x1'); // second is a cache hit
    expect(calls.length).toBe(1);
    expect(readFileSync(join(dir, 'requests.jsonl'), 'utf8').trim().split('\n').length).toBe(1);
    const { f: f2, calls: calls2 } = fakeFetch(() => ({}));
    const rep = new Rpc({ cacheDir: dir, replay: true, fetchImpl: f2 });
    expect(await rep.call('eth_getBalance', ['0xabc', '0x10'])).toBe('0x1');
    expect(calls2.length).toBe(0);
    expect(rep.stats.liveRequests).toBe(0);
  });
  it('replay fails CLOSED on a miss: no live fallback, the miss is listed', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'sp-rpc-'));
    const { f, calls } = fakeFetch(() => ({}));
    await new Rpc({ cacheDir: dir, fetchImpl: f, sleep: noSleep }).call('eth_getBalance', ['0xabc', '0x10']);
    const rep = new Rpc({ cacheDir: dir, replay: true, fetchImpl: f });
    await expect(rep.call('eth_getBalance', ['0xdef', '0x10'])).rejects.toBeInstanceOf(ReplayMiss);
    expect(rep.misses).toEqual([{ method: 'eth_getBalance', params: ['0xdef', '0x10'] }]);
    expect(calls.length).toBe(1);
  });
  it('replay without a cache file is an error, not an empty cache', () => {
    expect(() => new Rpc({ cacheDir: join(tmpdir(), 'sp-does-not-exist-xyz'), replay: true })).toThrow(/not found/);
    expect(() => new Rpc({ replay: true })).toThrow(/requires a cache directory/);
  });
  it('refuses moving block tags when caching, allows them when marked unpinned (never cached)', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'sp-rpc-'));
    const { f, calls } = fakeFetch(() => ({}));
    const r = new Rpc({ cacheDir: dir, fetchImpl: f, sleep: noSleep });
    await expect(r.call('eth_getBalance', ['0xabc', 'latest'])).rejects.toBeInstanceOf(UnpinnedRequest);
    expect(calls.length).toBe(0);
    await r.call('eth_blockNumber', [], { unpinned: true });
    await r.call('eth_getBalance', ['0xabc', 'latest'], { unpinned: true });
    await r.call('eth_getBalance', ['0xabc', 'latest'], { unpinned: true });
    expect(calls.length).toBe(3);
    expect(() => readFileSync(join(dir, 'requests.jsonl'))).toThrow(); // nothing cached
  });
  it('caches JSON-RPC errors and re-raises them as RpcError', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'sp-rpc-'));
    const { f, calls } = fakeFetch((b) => ({ json: { jsonrpc: '2.0', id: b.id, error: { code: 3, message: 'execution reverted: ', data: '0x' } } }));
    const r = new Rpc({ cacheDir: dir, fetchImpl: f, sleep: noSleep });
    await expect(r.call('eth_call', [{ to: '0x1' }, '0x5'])).rejects.toMatchObject({ name: 'RpcError', code: 3 });
    await expect(r.call('eth_call', [{ to: '0x1' }, '0x5'])).rejects.toBeInstanceOf(RpcError);
    expect(calls.length).toBe(1);
  });
  it('retries HTTP 429 with backoff, then succeeds; gives up after the bound', async () => {
    let n = 0;
    const { f } = fakeFetch(() => (++n < 3 ? { status: 429 } : {}));
    const sleeps: number[] = [];
    const r = new Rpc({ fetchImpl: f, sleep: async (ms) => { sleeps.push(ms); } });
    expect(await r.call('eth_chainId')).toBe('0x1');
    expect(r.stats.retries).toBe(2);
    expect(sleeps.slice(0, 2)).toEqual([1000, 2000]);
    const { f: always } = fakeFetch(() => ({ status: 429 }));
    await expect(new Rpc({ fetchImpl: always, sleep: noSleep, maxRetries: 2 }).call('eth_chainId')).rejects.toThrow(/gave up after 3 attempts/);
  });
  it('sliding-window limiter delays the request that would exceed the cap', async () => {
    let t = 0;
    const waits: number[] = [];
    const { f } = fakeFetch(() => ({}));
    const r = new Rpc({ fetchImpl: f, maxRequests: 2, windowMs: 1000, now: () => t, sleep: async (ms) => { waits.push(ms); t += ms; } });
    await r.call('eth_chainId'); await r.call('eth_chainId'); // two fit
    expect(waits.length).toBe(0);
    await r.call('eth_chainId'); // third must wait for the first stamp to age out
    expect(waits.length).toBeGreaterThan(0);
    expect(t).toBeGreaterThanOrEqual(1000);
  });
});

describe('Rpc: what may be cached', () => {
  it('head-dependent methods and omitted block parameters count as moving', () => {
    expect(isMoving('eth_blockNumber', [])).toBe(true);
    expect(isMoving('eth_gasPrice', [])).toBe(true);
    expect(isMoving('eth_getBalance', ['0xabc'])).toBe(true); // block omitted = latest
    expect(isMoving('eth_call', [{ to: '0x1' }])).toBe(true);
    expect(isMoving('eth_getBalance', ['0xabc', '0x10'])).toBe(false);
    expect(isMoving('eth_getLogs', [{ fromBlock: '0x1', toBlock: '0x2' }])).toBe(false);
    expect(isMoving('eth_getLogs', [{ fromBlock: '0x1', toBlock: 'latest' }])).toBe(true);
  });
  it('refuses an implicit-latest state read when caching (never freezes a moving answer)', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'sp-rpc-'));
    const { f, calls } = fakeFetch(() => ({}));
    const r = new Rpc({ cacheDir: dir, fetchImpl: f, sleep: noSleep });
    await expect(r.call('eth_getBalance', ['0xabc'])).rejects.toBeInstanceOf(UnpinnedRequest);
    await expect(r.call('eth_blockNumber')).rejects.toBeInstanceOf(UnpinnedRequest);
    expect(calls.length).toBe(0);
  });
  it('does not cache a null tx/receipt (not seen yet) or a transient JSON-RPC error', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'sp-rpc-'));
    let mode: 'null' | 'rate' = 'null';
    const { f, calls } = fakeFetch((b) => mode === 'null'
      ? { json: { jsonrpc: '2.0', id: b.id, result: null } }
      : { json: { jsonrpc: '2.0', id: b.id, error: { code: -32005, message: 'rate limited' } } });
    const r = new Rpc({ cacheDir: dir, fetchImpl: f, sleep: noSleep });
    expect(await r.call('eth_getTransactionByHash', ['0xaa'])).toBeNull();
    expect(await r.call('eth_getTransactionByHash', ['0xaa'])).toBeNull();
    expect(calls.length).toBe(2); // asked twice: nothing was cached
    mode = 'rate';
    await expect(r.call('eth_getBalance', ['0xabc', '0x10'])).rejects.toMatchObject({ code: -32005 });
    await expect(r.call('eth_getBalance', ['0xabc', '0x10'])).rejects.toMatchObject({ code: -32005 });
    expect(calls.length).toBe(4);
    expect(() => readFileSync(join(dir, 'requests.jsonl'))).toThrow();
  });
  it('coalesces concurrent identical calls into one live request', async () => {
    const { f, calls } = fakeFetch(() => ({}));
    const r = new Rpc({ fetchImpl: f, sleep: noSleep });
    const [a, b] = await Promise.all([r.call('eth_chainId'), r.call('eth_chainId')]);
    expect([a, b]).toEqual(['0x1', '0x1']);
    expect(calls.length).toBe(1);
  });
  it('skips a truncated trailing cache line in record mode, refuses it in replay', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'sp-rpc-'));
    const { f } = fakeFetch(() => ({}));
    await new Rpc({ cacheDir: dir, fetchImpl: f, sleep: noSleep }).call('eth_getBalance', ['0xabc', '0x10']);
    appendFileSync(join(dir, 'requests.jsonl'), '{"key":"abc","meth');
    expect(() => new Rpc({ cacheDir: dir, fetchImpl: f })).not.toThrow();
    expect(() => new Rpc({ cacheDir: dir, replay: true })).toThrow(/corrupt cache line/);
  });
});

describe('Rpc: retry policy', () => {
  it('retries HTTP 5xx and a network exception, then succeeds', async () => {
    let n = 0;
    const f = (async (_u: unknown, init: { body: string }) => {
      n++;
      if (n === 1) return { status: 503, text: async () => 'busy' };
      if (n === 2) throw new Error('ECONNRESET');
      return { status: 200, text: async () => JSON.stringify({ jsonrpc: '2.0', id: JSON.parse(init.body).id, result: '0x7' }) };
    }) as unknown as typeof fetch;
    const r = new Rpc({ fetchImpl: f, sleep: noSleep });
    expect(await r.call('eth_chainId')).toBe('0x7');
    expect(r.stats.retries).toBe(2);
  });
  it('does not retry a non-JSON 4xx body (a misconfigured endpoint), and says so', async () => {
    let n = 0;
    const f = (async () => { n++; return { status: 403, text: async () => '<html>forbidden</html>' }; }) as unknown as typeof fetch;
    await expect(new Rpc({ fetchImpl: f, sleep: noSleep }).call('eth_chainId')).rejects.toThrow(/non-JSON response \(HTTP 403\)/);
    expect(n).toBe(1);
  });
});
