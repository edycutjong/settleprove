/**
 * `size` and the `prove` dry run against a SCRIPTED node (a model of the sponsor's documented behaviour: gas floor with
 * `payer`, checkPayment decisions by the P1a-measured rules). It tests the maths and the planner's wiring; the live
 * numbers come from running the commands against Atlantic, not from this model.
 */
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { decodeAbiParameters, encodeAbiParameters } from 'viem';
import { describe, expect, it } from 'vitest';
import { SELECTORS } from '../src/abi.js';
import { populationFloor } from '../src/prove/cli.js';
import { KNOWN_0X53_TX, REFERENCE_APP_DEFAULT, buildPlan } from '../src/prove/plan.js';
import { Rpc } from '../src/rpc.js';
import { CTX_TYPE, GWEI, KIT_FALLBACK_GAS, bisectMinGas, computeSize } from '../src/sizer.js';
import type { Hex } from '../src/types.js';

const SPONSOR = '0xfa219F1493D5ee63cEbC266327E40F0A299D431B' as Hex;
const REG = '0x6971878d08a820dcd2ac83a879752788ade4f6c5';
const A = ('0x' + 'a1'.repeat(20)) as Hex;
const B = ('0x' + 'b2'.repeat(20)) as Hex;
const MIN_GAS = 34_266;
const hx = (n: number | bigint): string => '0x' + BigInt(n).toString(16);
const word = (n: bigint): string => '0x' + n.toString(16).padStart(64, '0');

function node(opts: { estimateFails?: boolean; baseFee?: bigint; gasPrice?: bigint; granted?: boolean } = {}) {
  const baseFee = opts.baseFee ?? GWEI;
  const f = (async (_u: unknown, init: { body: string }) => {
    const { id, method, params } = JSON.parse(init.body);
    const reply = (result: unknown) => ({ status: 200, text: async () => JSON.stringify({ jsonrpc: '2.0', id, result }) });
    const err = (message: string) => ({ status: 200, text: async () => JSON.stringify({ jsonrpc: '2.0', id, error: { code: 3, message } }) });
    const p = params as any[];
    switch (method) {
      case 'eth_blockNumber': return reply(hx(1000));
      case 'eth_chainId': return reply(hx(688689));
      case 'eth_gasPrice': return reply(hx(opts.gasPrice ?? 10n * GWEI));
      case 'eth_getBlockByNumber': return reply({ baseFeePerGas: hx(baseFee) });
      case 'eth_getTransactionCount': return reply('0x1');
      case 'eth_getBalance': return reply(hx(19_979_000_000_000_000n));
      case 'eth_getTransactionByHash': return reply(p[0] === KNOWN_0X53_TX ? { payer: SPONSOR } : null);
      case 'eth_estimateGas': {
        const b = p[0];
        if (b.payer) return opts.estimateFails ? err('estimate failed') : reply(hx(44_564));
        return reply(hx(52_000)); // the willPay tx estimate
      }
      case 'eth_call': {
        const b = p[0];
        const to = String(b.to).toLowerCase();
        const data: string = b.data;
        if (to === SPONSOR.toLowerCase()) {
          const s = data.slice(0, 10);
          if (s === SELECTORS.maxGasLimitPerTx) return reply(word(300_000n));
          if (s === SELECTORS.registry) return reply(word(BigInt(REG)));
          if (s === SELECTORS.granted) return reply(word(opts.granted === false ? 0n : 1n));
          if (s === SELECTORS.remainingBudgetWei) return reply(word(20_000_000_000_000_000n));
          if (s === SELECTORS.willPay) return reply(word(1n));
          if (s === SELECTORS.checkPayment) {
            const [c] = decodeAbiParameters([CTX_TYPE], ('0x' + data.slice(10)) as Hex) as unknown as [any];
            const call = c.calls[0];
            let d = 0;
            if (call.value !== 0n) d = 6; else if (call.data.slice(0, 10) !== SELECTORS.run) d = 7; else if (c.gasLimit > 300_000n) d = 8;
            return reply(encodeAbiParameters([{ type: 'uint8' }, { type: 'uint256' }, { type: 'uint256' }], [d, c.gasLimit * c.maxFeePerGas, 20_000_000_000_000_000n] as any));
          }
        }
        if (to === REG) {
          if (data.startsWith(SELECTORS.maxGasPriceOf)) return reply(word(20n * GWEI));
          if (data.startsWith(SELECTORS.lockedBalanceOf)) return reply(word(409n * 10n ** 18n));
        }
        // the reference app: needs payer and enough gas; run(0) reverts
        if (!b.payer) return reply('0x');
        if (BigInt(b.gas) < BigInt(MIN_GAS)) return err('out of gas');
        if (data === SELECTORS.run + '0'.repeat(64)) return err('execution reverted: ZeroInput');
        return reply('0x');
      }
    }
    return err(`unscripted ${method}`);
  }) as unknown as typeof fetch;
  return new Rpc({ fetchImpl: f, sleep: async () => {} });
}
const RUN1 = `${SELECTORS.run}${'0'.repeat(63)}1` as Hex;
const SIZE_IN = { sponsor: SPONSOR, sender: B, target: REFERENCE_APP_DEFAULT as Hex, data: RUN1, margin: 0.1, k: 2, minFeeWei: GWEI };

describe('size', () => {
  it('bisects the smallest succeeding gas exactly', async () => {
    const r = await bisectMinGas(node(), { from: B, to: REFERENCE_APP_DEFAULT as Hex, data: RUN1 }, SPONSOR, GWEI, '0x3e8');
    expect(r!.gas).toBe(BigInt(MIN_GAS));
    expect(r!.probes).toBeLessThanOrEqual(20);
  });
  it('returns null when the call reverts regardless of gas (run(0))', async () => {
    expect(await bisectMinGas(node(), { from: B, to: REFERENCE_APP_DEFAULT as Hex, data: `${SELECTORS.run}${'0'.repeat(64)}` as Hex }, SPONSOR, GWEI, '0x3e8')).toBeNull();
  });
  it('kit-default = ceil(estimate x 1.2) at max(1 gwei, eth_gasPrice, base fee); ours = ceil(min x 1.1) at k x base fee', async () => {
    const p = await computeSize(node(), SIZE_IN);
    expect(p.kitDefault).toMatchObject({ gasLimit: 53_477n, maxFeePerGas: 10n * GWEI, gasSource: 'estimate x 1.2' });
    expect(p.ours.gasLimit).toBe(37_693n); // ceil(1.10 x 34,266), the P1a number
    expect(p.ours.maxFeePerGas).toBe(2n * GWEI);
    expect(p.kitDefault.preview).toMatchObject({ decision: 'Approved', reserveWei: 53_477n * 10n * GWEI });
    expect(p.ours.preview).toMatchObject({ decision: 'Approved', reserveWei: 37_693n * 2n * GWEI });
    expect(p.obligation).toMatchObject({ source: 'estimate', wei: 34_266n * GWEI });
  });
  it('falls back to the kit 150,000 gas when estimation fails, and says so', async () => {
    const p = await computeSize(node({ estimateFails: true }), SIZE_IN);
    expect(p.kitDefault.gasLimit).toBe(KIT_FALLBACK_GAS);
    expect(p.kitDefault.gasSource).toBe('fallback');
  });
  it('clamps the fee to maxGasPriceOf and applies the supplied gas floor', async () => {
    const p = await computeSize(node({ baseFee: 15n * GWEI }), { ...SIZE_IN, gasFloor: 40_000n });
    expect(p.ours.maxFeePerGas).toBe(20n * GWEI);
    expect(p.ours.feeClamped).toBe(true);
    expect(p.ours.gasLimit).toBe(40_000n);
  });
  it('refuses when the base fee exceeds the clamped cap', async () => {
    const p = await computeSize(node({ baseFee: 25n * GWEI }), SIZE_IN);
    expect(p.ours.refused).toMatch(/base fee/);
  });
});

describe('prove dry run', () => {
  const env = { A, B, sponsor: SPONSOR, reference: REFERENCE_APP_DEFAULT as Hex };
  it('predicts the whole plan the way the sponsor decides, and passes the caps', async () => {
    const p = await buildPlan(node(), env, { populationFloor: 37_693n });
    const by = Object.fromEntries(p.rows.map((r) => [r.id, r]));
    expect(by.T0!.predictor).toBe('ok');
    expect(by.T1!.predictor).toBe('would-revert');
    expect(by.T2!.predictor).toBe('would-decline: NonZeroValue');
    expect(by.T5!.predictor).toBe('would-decline: WrongSelector');
    expect(by.T6!.predictor).toBe('direct-reserve');
    expect(by.T3!.predictor).toBe('ok');
    expect(p.rows.every((r) => r.predictorOk)).toBe(true);
    expect(p.caps.ok).toBe(true);
    expect(p.caps.counts).toEqual({ sponsored53: 6, direct: 1, total: 7, approved: 4 });
    expect(p.preflight.problems).toEqual([]);
    expect(by.T6!.reserveWorstCaseWei).toBe(21_000n * GWEI);
  });
  it('preflight tells a reviewer whose accounts are not granted which flag to use', async () => {
    const p = await buildPlan(node({ granted: false }), env);
    expect(p.preflight.problems.join('\n')).toMatch(/not granted on sponsor .*--sponsor/);
  });
  it('a kit-default fee above the cap says T3 would be skipped, not clamped', async () => {
    const p = await buildPlan(node({ gasPrice: 30n * GWEI }), env);
    expect(p.rows.find((r) => r.id === 'T3')!.notes.join()).toMatch(/SKIPPED, not clamped/);
  });
  it('derives the T0 gas floor from the population file: ceil(1.10 x the largest gasUsed for the exact calldata)', () => {
    const f = join(mkdtempSync(join(tmpdir(), 'sp-pop-')), 'a.jsonl');
    const row = (g: string, input: string, verdict = 'SPONSORED_OK') => JSON.stringify({ kind: 'tx', verdict, input, gasUsed: g });
    writeFileSync(f, [row('34266', RUN1), row('34000', RUN1), row('99999', '0xdeadbeef'), row('88888', RUN1, 'APPROVED_TARGET_REVERTED'), '{"kind":"summary"}'].join('\n'));
    expect(populationFloor(f, RUN1)).toBe(37_693n);
    expect(populationFloor(f, '0x12345678')).toBeNull();
  });
});
