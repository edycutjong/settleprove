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
  reserveWorstCaseWei: 0n, call: { to: '0x8C8bd92385A2945b1C9Dc3e6E33b4b24E09c0983', value: 0n, data: '0xa444f5e9' + '0'.repeat(63) + '1' }, check: null, predictor: '', predictorOk: true, notes: [],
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
