import { describe, expect, it } from 'vitest';
import { mkdtempSync, mkdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { generatePrivateKey, privateKeyToAccount } from 'viem/accounts';
import { decodeSigned, recoverSender } from '../src/codec53.js';
import { earliestBaseline, loadKeys, signRow, SYSTEMIC_ERROR } from '../src/prove/send.js';
import type { PlanRow } from '../src/prove/plan.js';
import { checkNonceDeltas } from '../src/prove/budget.js';
import { runVerify } from '../src/prove/verify.js';
import { Rpc } from '../src/rpc.js';
import type { Hex } from '../src/types.js';

// throwaway keys generated in-process: no real wallet appears in the tests
const kA = generatePrivateKey();
const kB = generatePrivateKey();
const aA = privateKeyToAccount(kA).address;
const aB = privateKeyToAccount(kB).address;
const SPONSOR = '0xfa219F1493D5ee63cEbC266327E40F0A299D431B' as Hex;
const row = (kind: '0x53' | '0x2'): PlanRow => ({
  id: kind === '0x53' ? 'T0' : 'T6', account: 'A', sender: aA, label: 'x', kind, expect: 'SPONSORED_OK', expectApproved: true, gasLimit: 37693n, maxFeePerGas: 2_000_000_000n,
  reserveWorstCaseWei: 0n, call: { to: '0x8C8bd92385A2945b1C9Dc3e6E33b4b24E09c0983', value: 0n, data: ('0xa444f5e9' + '0'.repeat(63) + '1') as `0x${string}` }, check: null, predictor: '', predictorOk: true, notes: [],
});

describe('send path', () => {
  it('loadKeys accepts a key that controls its address and never echoes it', () => {
    const k = loadKeys({ PHAROS_KEY_A: kA, PHAROS_KEY_B: kB }, { A: aA, B: aB });
    expect(k.A).toBe(kA);
  });
  it('loadKeys refuses a key that does not control the public address, without printing the key', () => {
    let msg = '';
    try { loadKeys({ PHAROS_KEY_A: kB, PHAROS_KEY_B: kB }, { A: aA, B: aB }); } catch (e) { msg = (e as Error).message; }
    expect(msg).toMatch(/does not control PHAROS_ADDR_A/);
    expect(msg).not.toContain(kB);
  });
  it('loadKeys refuses a missing or malformed key', () => {
    expect(() => loadKeys({ PHAROS_KEY_B: kB }, { A: aA, B: aB })).toThrow(/PHAROS_KEY_A/);
    expect(() => loadKeys({ PHAROS_KEY_A: '0x12', PHAROS_KEY_B: kB }, { A: aA, B: aB })).toThrow(/PHAROS_KEY_A/);
  });
  it('a signed type-0x53 tx decodes back to the same fields and recovers the sender', async () => {
    const s = await signRow(row('0x53'), { nonce: 3n, gasLimit: 37693n, maxFeePerGas: 2_000_000_000n, sponsor: SPONSOR, key: kA });
    expect(s.raw.startsWith('0x53')).toBe(true);
    const t = decodeSigned(s.raw);
    expect(t.payer.toLowerCase()).toBe(SPONSOR.toLowerCase());
    expect(t.payerData).toBe('0x');
    expect(t.nonce).toBe(3n);
    expect((await recoverSender(t)).toLowerCase()).toBe(aA.toLowerCase());
  });
  it('a signed T6 is a plain type-0x2 tx to the sponsor path', async () => {
    const r = row('0x2');
    const s = await signRow(r, { nonce: 4n, gasLimit: 52489n, maxFeePerGas: 2_000_000_000n, sponsor: SPONSOR, key: kA });
    expect(s.raw.startsWith('0x02')).toBe(true);
    expect(s.hash).toMatch(/^0x[0-9a-f]{64}$/);
  });
  it('systemic sponsor errors are recognised and never re-signed', () => {
    for (const m of ['errcode 164 TX_SPONSOR_BELOW_WATER_LEVEL', 'sponsor exit pending', 'TX_GAS_PAYER_AUTH_NULL']) expect(SYSTEMIC_ERROR.test(m)).toBe(true);
    expect(SYSTEMIC_ERROR.test('max fee per gas less than block base fee')).toBe(false);
  });
  it('the earliest baseline is per account pair, so a reviewer with fresh accounts is never refused by the author\'s runs', () => {
    const runs = mkdtempSync(join(tmpdir(), 'sp-runs-'));
    const snap = (a: Hex, b: Hex, nA: number): string => JSON.stringify({ accounts: { A: { address: a, nonce: nA, remainingBudgetWei: '20000000000000000' }, B: { address: b, nonce: 1, remainingBudgetWei: '10000000000000000' }, C: { address: '0x' + '0'.repeat(40), nonce: 1, remainingBudgetWei: '0' } } });
    for (const [d, s] of [['2026-12-12T10-00-00-000Z', snap(aA, aB, 1)], ['2026-12-13T10-00-00-000Z', snap(aA, aB, 7)]] as const) { mkdirSync(join(runs, d, 'snapshots'), { recursive: true }); writeFileSync(join(runs, d, 'snapshots', 'pre.json'), s); }
    const mine = earliestBaseline(runs, aA, aB)!;
    expect(mine.baseline.A).toBe(1n);
    const other = privateKeyToAccount(generatePrivateKey()).address;
    expect(earliestBaseline(runs, other, aB)).toBeNull();
    // with A already 6 sends past its baseline, the seventh A send is refused
    expect(checkNonceDeltas(mine.baseline, { A: 8n, B: 1n, C: 1n }).join()).toMatch(/A nonce moved 7/);
    expect(checkNonceDeltas(mine.baseline, { A: 7n, B: 2n, C: 1n })).toEqual([]);
  });
  it('verify refuses an evidence directory without a ledger', async () => {
    await expect(runVerify(mkdtempSync(join(tmpdir(), 'sp-ev-')), new Rpc({ url: 'http://127.0.0.1:9', maxRetries: 0 }))).rejects.toThrow(/send-ledger/);
  });
});

import { runSends, type Ledger, type LedgerSend } from '../src/prove/send.js';
import { checkCaps } from '../src/prove/budget.js';
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import type { PlanResult } from '../src/prove/plan.js';

const ZERO = `0x${'0'.repeat(64)}`;
const mkPlan = (): PlanResult => {
  const ids = ['T0', 'T1', 'T6', 'T2', 'T5', 'T3', 'T4'];
  const rows = ids.map((id) => ({ ...row(id === 'T6' ? '0x2' : '0x53'), id, account: (id === 'T0' ? 'B' : 'A') as 'A' | 'B', sender: id === 'T0' ? aB : aA, expect: id === 'T2' || id === 'T5' ? 'DECLINED_SENDER_PAID' : 'SPONSORED_OK', expectApproved: ['T0', 'T1', 'T3', 'T4'].includes(id), reserveWorstCaseWei: 100n }));
  return { sponsor: SPONSOR, reference: rows[0]!.call.to, size: {} as never, rows, caps: checkCaps(rows.map((r) => ({ id: r.id, account: r.account, kind: r.kind, expectApproved: r.expectApproved, reserveWorstCaseWei: r.reserveWorstCaseWei }))), preflight: { head: 1, baseFeeWei: 1n, maxGasPriceWei: 20_000_000_000n, chainId: 688689n, payerSupported: true, historyProbe: { block: 1, readable: true }, accounts: [], senderPaidWorstCaseWei: { A: 0n, B: 0n }, problems: [] }, t6GasEstimate: 1n, populationFloor: null };
};
const entry = (id: string, state: LedgerSend['state'], hash: Hex | null = null): LedgerSend => ({ id, account: id === 'T0' ? 'B' : 'A', nonce: 1, hash, state, gasLimit: '1', maxFeePerGas: '1', worstCaseWei: '1', attempt: 1 });
const setup = (sends: LedgerSend[], blocked?: string): { runs: string; ledger: Ledger } => {
  const runs = join(mkdtempSync(join(tmpdir(), 'sp-send-')), 'runs');
  const runDir = join(runs, '2026-12-12T00-00-00-000Z');
  mkdirSync(join(runDir, 'snapshots'), { recursive: true }); mkdirSync(join(runDir, 'tx'), { recursive: true });
  const plan = mkPlan();
  const planJson = JSON.stringify({ kind: 'plan', ...plan }, (_k, v) => (typeof v === 'bigint' ? v.toString() : v), 2) + '\n';
  writeFileSync(join(runDir, 'plan.json'), planJson);
  const ledger: Ledger = { version: 1, planSha256: createHash('sha256').update(planJson).digest('hex'), sponsor: SPONSOR, accounts: { A: aA, B: aB }, runDir, sends, ...(blocked ? { blocked } : {}) };
  writeFileSync(join(runs, 'send-ledger.json'), JSON.stringify(ledger));
  return { runs, ledger };
};
const base = { env: { A: aA, B: aB, sponsor: SPONSOR, reference: SPONSOR }, keys: { A: kA, B: kB }, log: () => undefined, sleep: async () => undefined };

describe('send path guards', () => {
  it('refuses --runs-dir with --broadcast (the global caps live in runs/)', async () => {
    const r = await runSends({ ...base, rpc: {} as Rpc, plan: mkPlan(), runsDir: '/tmp/elsewhere', broadcast: true, force: false });
    expect(r.ok).toBe(false);
    expect(r.refused.join()).toMatch(/--runs-dir is not allowed with --broadcast/);
  });
  it('refuses to resume a BLOCKED ledger', async () => {
    const { runs } = setup([entry('T0', 'included', `0x${'11'.repeat(32)}`)], 'systemic sponsor error on T2: errcode 164');
    const rel = process.cwd();
    process.chdir(join(runs, '..'));
    try {
      const r = await runSends({ ...base, rpc: {} as Rpc, plan: mkPlan(), runsDir: 'runs', broadcast: true, force: true });
      expect(r.ok).toBe(false);
      expect(r.refused.join()).toMatch(/BLOCKED/);
    } finally { process.chdir(rel); }
  });
  it('refuses a second broadcast without --force, naming the global caps', async () => {
    const { runs } = setup([entry('T0', 'included', `0x${'11'.repeat(32)}`)]);
    const rel = process.cwd();
    process.chdir(join(runs, '..'));
    try {
      const r = await runSends({ ...base, rpc: {} as Rpc, plan: mkPlan(), runsDir: 'runs', broadcast: true, force: false });
      expect(r.ok).toBe(false);
      expect(r.refused.join()).toMatch(/--force/);
    } finally { process.chdir(rel); }
  });
  it('--force resume adopts a signed-but-unrecorded tx that landed on chain and never signs it again', async () => {
    const hash = `0x${'22'.repeat(32)}` as Hex;
    const ids = ['T0', 'T1', 'T6', 'T2', 'T5', 'T3', 'T4'];
    const sends = ids.map((id) => (id === 'T1' ? entry('T1', 'signed', hash) : entry(id, 'included', `0x${'33'.repeat(32)}`)));
    const { runs } = setup(sends);
    const calls: string[] = [];
    const fake = { call: async (m: string, p: unknown[]): Promise<unknown> => {
      calls.push(m);
      if (m === 'eth_getTransactionByHash') return { hash: p[0], blockNumber: '0x10' };
      if (m === 'eth_getTransactionReceipt') return { status: '0x0', gasUsed: '0x8000', blockNumber: '0x10', logs: [{ address: SPONSOR, topics: [], data: '0x', logIndex: '0x0', transactionHash: p[0], blockNumber: '0x10' }] };
      if (m === 'eth_call') return ZERO;
      return '0x1';
    } } as unknown as Rpc;
    const rel = process.cwd();
    process.chdir(join(runs, '..'));
    try {
      const r = await runSends({ ...base, rpc: fake, plan: mkPlan(), runsDir: 'runs', broadcast: true, force: true });
      expect(r.signed).toEqual([]);
      expect(calls).not.toContain('eth_sendRawTransaction');
      const t1 = r.ledger!.sends.find((s) => s.id === 'T1')!;
      expect(t1.state).toBe('included');
      expect(t1.hash).toBe(hash);
      expect(JSON.parse(readFileSync(join(runs, 'send-ledger.json'), 'utf8')).sends.find((s: LedgerSend) => s.id === 'T1').state).toBe('included');
    } finally { process.chdir(rel); }
  });
});
