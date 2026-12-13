/** `audit --tx` and `prove --proof` over the committed real evidence (offline replay) plus a stubbed RPC for the out-of-scope branches. */
import { spawnSync } from 'node:child_process';
import { cpSync, existsSync, mkdtempSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { Rpc } from '../src/rpc.js';
import { runTxAudit } from '../src/txmode.js';
import type { Hex } from '../src/types.js';

const ROOT = join(import.meta.dirname, '..');
const CLI = join(ROOT, 'dist', 'cli.js');
const CACHE = join(ROOT, 'evidence', 'rpc-cache');
const OFFLINE = { ...process.env, PHAROS_RPC_URL: 'http://127.0.0.1:9', NO_COLOR: '1' };
const run = (args: string[]) => spawnSync('node', [CLI, ...args], { cwd: ROOT, env: OFFLINE, encoding: 'utf8' });
const ledger = JSON.parse(readFileSync(join(ROOT, 'evidence', 'send-ledger.json'), 'utf8')) as { sends: { id: string; hash: Hex; observed: string; blockNumber: number }[] };
const H = Object.fromEntries(ledger.sends.map((s) => [s.id, s.hash]));

describe('audit --tx (offline replay of the committed boundary evidence)', () => {
  it('dist is built (run `npm run build`; `npm test` does it for you)', () => {
    expect(existsSync(CLI)).toBe(true);
  });

  it('attributes every boundary hash with its recorded verdict, VERIFIED identity, exit 0', () => {
    const r = run(['audit', '--tx', ...ledger.sends.map((s) => s.hash), '--replay', CACHE, '--ci']);
    expect(r.status).toBe(0);
    const recs = r.stdout.trim().split('\n').map((l) => JSON.parse(l));
    expect(recs).toHaveLength(7);
    for (const s of ledger.sends) {
      const rec = recs.find((x) => x.hash === s.hash);
      expect(rec.state).toBe('ATTRIBUTED');
      expect(rec.verdict).toBe(s.observed);
      expect(rec.identity.tier).toBe('VERIFIED');
      expect(rec.blockVerdict).toBe('MATCHED');
      expect(rec.clean).toBe(true);
    }
  });

  it('states who paid, the quota debited and why, from the measured numbers', () => {
    const flat = (x: string): string => x.replace(/\s+/g, ' ');
    const out = flat(run(['audit', '--tx', H.T1!, '--replay', CACHE]).stdout);
    expect(out).toMatch(/APPROVED_TARGET_REVERTED/);
    expect(out).toMatch(/Who paid: the sponsor/);
    expect(out).toMatch(/Quota debited: 75_386_000_000_000 wei, the reservation/);
    expect(out).toMatch(/which equals the reservation/);
    expect(out).toMatch(/gasUsed 34233 x effectiveGasPrice 1_000_000_000 wei \(receipt\) = 34_233_000_000_000 wei/);
    expect(out).toMatch(/2\.2x as much quota was debited as the vault was charged/);
    expect(out).toMatch(/answer +paid by the sponsor 0xfa21\.\.\.431b \| quota debited 75_386_000_000_000 wei \(2\.2x the 34_233_000_000_000 wei that settled\) \| approved, call reverted/);
    const dec = flat(run(['audit', '--tx', H.T2!, '--replay', CACHE]).stdout);
    expect(dec).toMatch(/Who paid: the sender/);
    expect(dec).toMatch(/Quota debited: none/);
    expect(dec).toMatch(/no sponsor approval is observed/);
    expect(dec).toMatch(/27_399_000_000_000 wei of fee/);
    const direct = flat(run(['audit', '--tx', H.T6!, '--replay', CACHE]).stdout);
    expect(direct).toMatch(/called the sponsor directly/);
    expect(direct).toMatch(/remaining budget at the sponsor read/);
    expect(direct).toMatch(/21_000_000_000_000 wei/);
  });

  it('the same-call pair shows the 534_770 vs 75_386 reservation against the same obligation', () => {
    const r = run(['audit', '--tx', H.T3!, H.T4!, '--replay', CACHE, '--ci']);
    const [a, b] = r.stdout.trim().split('\n').map((l) => JSON.parse(l));
    expect(a.reservedWei).toBe('534770000000000');
    expect(b.reservedWei).toBe('75386000000000');
    expect(a.feeObligationWei).toBe(b.feeObligationWei);
    const human = run(['audit', '--tx', H.T3!, H.T4!, '--replay', CACHE]).stdout.replace(/\s+/g, ' ');
    expect(human).toMatch(/reservation vs settlement Same call, same 34_266_000_000_000 wei settled: 534_770_000_000_000 wei of quota debited .* versus 75_386_000_000_000 wei .*: 7\.1x less quota for the same work\./);
  });

  it('accepts hashes space- or comma-separated inside one argument', () => {
    const r = run(['audit', '--tx', `${H.T0} ${H.T1},${H.T2}`, '--replay', CACHE, '--ci']);
    expect(r.status).toBe(0);
    expect(r.stdout.trim().split('\n')).toHaveLength(3);
  });

  it('replay is deterministic and fails closed on an unknown hash (exit 2, no live fallback)', () => {
    const a = run(['audit', '--tx', H.T0!, '--replay', CACHE]);
    const b = run(['audit', '--tx', H.T0!, '--replay', CACHE]);
    expect(a.stdout).toBe(b.stdout);
    const miss = run(['audit', '--tx', `0x${'ab'.repeat(32)}`, '--replay', CACHE]);
    expect(miss.status).toBe(2);
    expect(miss.stderr).toMatch(/replay cache miss \(fails closed/);
    expect(miss.stdout).toBe('');
  });

  it('usage errors exit 2: malformed hash, range flags with --tx, stray positional', () => {
    expect(run(['audit', '--tx', '0x12']).stderr).toMatch(/32-byte hex hashes/);
    expect(run(['audit', '--tx', H.T0!, '--from-block', '1', '--to-block', '2']).status).toBe(2);
    expect(run(['audit', H.T0!]).stderr).toMatch(/unexpected argument/);
  });
});

/** A tiny fake node: one block holding one plain transfer that has nothing to do with the sponsor. */
function stubFetch(txs: Record<string, unknown>, blocks: Record<string, unknown>): typeof fetch {
  return (async (_u: unknown, init?: { body?: string }) => {
    const { method, params, id } = JSON.parse(init!.body!) as { method: string; params: unknown[]; id: number };
    let result: unknown = null;
    if (method === 'eth_getTransactionByHash') result = txs[params[0] as string] ?? null;
    else if (method === 'eth_getBlockByNumber') result = blocks[params[0] as string] ?? null;
    else if (method === 'eth_getBlockReceipts') result = [{ transactionHash: Object.keys(txs)[0], transactionIndex: '0x0', status: '0x1', gasUsed: '0x5208', effectiveGasPrice: '0x3b9aca00', from: '0x1111111111111111111111111111111111111111', to: '0x2222222222222222222222222222222222222222', logs: [] }];
    else if (method === 'eth_call') result = '0x' + '0'.repeat(64);
    else if (method === 'eth_getBalance') result = '0x0';
    return new Response(JSON.stringify({ jsonrpc: '2.0', id, result }), { status: 200 });
  }) as typeof fetch;
}

describe('runTxAudit branches (stubbed node)', () => {
  const hash = `0x${'11'.repeat(32)}` as Hex;
  const tx = { hash, from: '0x1111111111111111111111111111111111111111', to: '0x2222222222222222222222222222222222222222', type: '0x2', blockNumber: '0x64', transactionIndex: '0x0', nonce: '0x0', input: '0x', value: '0x1', gas: '0x5208', maxFeePerGas: '0x3b9aca00', maxPriorityFeePerGas: '0x0' };
  const block = { number: '0x64', hash: `0x${'22'.repeat(32)}`, baseFeePerGas: '0x3b9aca00', transactions: [tx] };

  it('a plain tx that does not touch the sponsor is OUT_OF_SCOPE (a finding, never a guessed attribution)', async () => {
    const rpc = new Rpc({ fetchImpl: stubFetch({ [hash]: tx }, { '0x64': block }), sleep: async () => {} });
    const res = await runTxAudit({ rpc, hashes: [hash] });
    const a = res.audits[0]!;
    expect(a.state).toBe('OUT_OF_SCOPE');
    expect(a.clean).toBe(false);
    expect(a.row).toBeNull();
    expect(a.paragraph).toEqual([]);
    expect(a.identity?.tier).toBe('UNOBSERVABLE'); // the stub carries no signature: nothing is claimed
  });

  it('an unknown hash is NOT_FOUND and a pending tx is PENDING', async () => {
    const rpc = new Rpc({ fetchImpl: stubFetch({ [hash]: { ...tx, blockNumber: null } }, {}), sleep: async () => {} });
    const res = await runTxAudit({ rpc, hashes: [hash, `0x${'33'.repeat(32)}` as Hex] });
    expect(res.audits.map((a) => a.state)).toEqual(['PENDING', 'NOT_FOUND']);
    expect(res.audits.every((a) => !a.clean)).toBe(true);
  });
});

import { createServer } from 'node:http';
import { spawn } from 'node:child_process';
import { verifyRpcIdentity, type RpcTx53 } from '../src/codec53.js';

/** Runs the CLI against a local stub JSON-RPC server (spawnSync would block the server's event loop). */
async function runStub(args: string[], handler: (method: string, params: unknown[]) => unknown): Promise<{ status: number | null; stdout: string; stderr: string }> {
  const server = createServer((req, res) => {
    let body = '';
    req.on('data', (c) => { body += c; });
    req.on('end', () => {
      const { method, params, id } = JSON.parse(body) as { method: string; params: unknown[]; id: number };
      res.setHeader('content-type', 'application/json');
      res.end(JSON.stringify({ jsonrpc: '2.0', id, result: handler(method, params) }));
    });
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const port = (server.address() as { port: number }).port;
  try {
    return await new Promise((resolve) => {
      const p = spawn('node', [CLI, ...args], { cwd: ROOT, env: { ...process.env, PHAROS_RPC_URL: `http://127.0.0.1:${port}`, NO_COLOR: '1' } });
      let stdout = ''; let stderr = '';
      p.stdout.on('data', (c) => { stdout += c; });
      p.stderr.on('data', (c) => { stderr += c; });
      p.on('close', (status) => resolve({ status, stdout, stderr }));
    });
  } finally { server.close(); }
}

describe('audit --tx exit codes against a stub node', () => {
  const h = (n: string): string => `0x${n.repeat(32)}`;
  const plain = { hash: h('11'), from: '0x1111111111111111111111111111111111111111', to: '0x2222222222222222222222222222222222222222', type: '0x2', blockNumber: '0x64', transactionIndex: '0x0', nonce: '0x0', input: '0x', value: '0x1', gas: '0x5208', maxFeePerGas: '0x3b9aca00', maxPriorityFeePerGas: '0x0' };
  const block = { number: '0x64', hash: h('22'), baseFeePerGas: '0x3b9aca00', transactions: [plain] };
  const node = (txs: Record<string, unknown>) => (method: string, params: unknown[]): unknown => {
    if (method === 'eth_getTransactionByHash') return txs[params[0] as string] ?? null;
    if (method === 'eth_getBlockByNumber') return block;
    if (method === 'eth_getBlockReceipts') return [{ transactionHash: h('11'), transactionIndex: '0x0', status: '0x1', gasUsed: '0x5208', effectiveGasPrice: '0x3b9aca00', from: plain.from, to: plain.to, logs: [] }];
    if (method === 'eth_call') return `0x${'0'.repeat(64)}`;
    if (method === 'eth_getBalance') return '0x0';
    return null;
  };

  it('OUT_OF_SCOPE exits 1, NOT_FOUND exits 2, PENDING exits 2, and --sponsor is named as the source', async () => {
    const out = await runStub(['audit', '--tx', h('11'), '--sponsor', '0xfa219F1493D5ee63cEbC266327E40F0A299D431B', '--ci'], node({ [h('11')]: plain }));
    expect(out.status).toBe(1);
    const rec = JSON.parse(out.stdout.trim());
    expect(rec.state).toBe('OUT_OF_SCOPE');
    expect(rec.sponsorSource).toBe('flag');
    expect((await runStub(['audit', '--tx', h('33')], node({}))).status).toBe(2);
    expect((await runStub(['audit', '--tx', h('11')], node({ [h('11')]: { ...plain, blockNumber: null } }))).status).toBe(2);
  }, 30_000);
});

describe('identity under a mutated RPC field', () => {
  const t1 = JSON.parse(readFileSync(join(ROOT, 'evidence', 'tx', readdirSync(join(ROOT, 'evidence', 'tx')).find((f) => f.startsWith('T1-'))!), 'utf8')) as { tx: RpcTx53 };
  it('the untouched RPC object re-derives (VERIFIED); a changed maxFeePerGas or sender is UNOBSERVABLE', async () => {
    expect((await verifyRpcIdentity(t1.tx)).tier).toBe('VERIFIED');
    expect((await verifyRpcIdentity({ ...t1.tx, maxFeePerGas: '0x1' })).tier).toBe('UNOBSERVABLE');
    expect((await verifyRpcIdentity({ ...t1.tx, from: '0x1111111111111111111111111111111111111111' })).tier).toBe('UNOBSERVABLE');
  });
});

describe('prove --proof (offline replay)', () => {
  it('its per-tx paragraphs are the text audit --tx prints (one generator)', () => {
    const proof = run(['prove', '--proof', 'evidence', '--replay', CACHE]).stdout.replace(/\s+/g, ' ');
    const cli = run(['audit', '--tx', H.T6!, '--replay', CACHE]).stdout;
    const para = cli.slice(cli.indexOf('Tx 0x'), cli.indexOf('audit --tx:')).trim().replace(/\s+/g, ' ');
    expect(proof).toContain(para);
  });

  it('renders the proof from the committed run: gates PASS, equalities hold, stamp says what it could not read', () => {
    const r = run(['prove', '--proof', 'evidence', '--replay', CACHE]);
    expect(r.status).toBe(0);
    expect(r.stdout).toMatch(/^# SUBMISSION_PROOF/);
    expect(r.stdout).toMatch(/UNOBSERVABLE \(the stamp is a live read/);
    expect(r.stdout).not.toMatch(/\| FAIL \|/);
    expect(r.stdout).toMatch(/budget fell 706_542_000_000_000 wei;.*: equal\./);
    expect(r.stdout).toMatch(/native balance fell 92_235_000_000_000 wei;.*: equal\./);
    expect(r.stdout).toMatch(/account C untouched/);
    for (const s of ledger.sends) expect(r.stdout).toContain(s.hash);
    const known = new Set(ledger.sends.map((x) => x.hash.toLowerCase()));
    for (const m of r.stdout.match(/0x[0-9a-fA-F]{64}/g) ?? []) expect(known.has(m.toLowerCase()), `unexpected 32-byte value in the proof: ${m.slice(0, 10)}...`).toBe(true);
    expect(r.stdout).toMatch(/## Headline\n\n\*\*Same call, same 34_266_000_000_000 wei settled: 534_770_000_000_000 wei of quota debited/);
    expect(r.stdout).toMatch(/the plan.s recorded freeze time precedes the first own tx \(a consistency check of two clocks, not independent proof\) \| PASS/);
  });

  it('a tampered plan.json flips the sha gate to FAIL and exits 1', () => {
    const dir = mkdtempSync(join(tmpdir(), 'sp-proof-'));
    cpSync(join(ROOT, 'evidence'), dir, { recursive: true, filter: (s) => !s.includes('rpc-cache') });
    const f = join(dir, 'plan.json');
    writeFileSync(f, readFileSync(f, 'utf8').replace('"T0"', '"T9"'));
    const r = run(['prove', '--proof', dir, '--replay', CACHE]);
    expect(r.status).toBe(1);
    expect(r.stdout).toMatch(/frozen plan\.json matches the ledger sha256 \| FAIL/);
    expect(r.stdout).toMatch(/DOES NOT match the send ledger/);
  });

  it('--proof is read-only: refuses send flags', () => {
    expect(run(['prove', '--proof', 'evidence', '--broadcast']).status).toBe(2);
  });
});

describe('scripts/reproduce.sh offline (the reviewer path)', () => {
  it('re-renders every committed output byte for byte with the network blocked', () => {
    const r = spawnSync('bash', [join(ROOT, 'scripts', 'reproduce.sh'), 'offline'], { cwd: ROOT, env: process.env, encoding: 'utf8' });
    expect(r.stdout).not.toMatch(/DIFFERENT/);
    expect(r.stdout.match(/IDENTICAL/g)).toHaveLength(7);
    expect(r.status).toBe(0);
  }, 60_000);
});
