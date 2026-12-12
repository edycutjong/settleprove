import { cpSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { CHALLENGE_SPONSOR, Chain, LOG_WINDOW } from '../src/chain.js';
import { runAudit } from '../src/engine.js';
import { blockLine, footer, jsonl, layout, ledgerHeader, rowLine } from '../src/report.js';
import { Rpc } from '../src/rpc.js';
import { ratio1dp, groupWei } from '../src/util.js';

/** fixtures/blocks-cache = real Atlantic responses for 7 chosen blocks (captured with `audit --blocks ... --cache-dir`). */
const FIX = join(import.meta.dirname, '..', 'fixtures', 'blocks-cache');
const BLOCKS = [34256368, 34256492, 34277324, 34298018, 34314875, 34449210, 34480154];

const audit = (dir = FIX, blocks = BLOCKS) => runAudit({ chain: new Chain(new Rpc({ cacheDir: dir, replay: true })), sponsor: CHALLENGE_SPONSOR, blocks, concurrency: 3 });
const render = (r: Awaited<ReturnType<typeof audit>>) => {
  const st = { color: false };
  const lay = layout(r.rows);
  const out = [ledgerHeader(st, lay)];
  for (const b of r.blocks) {
    out.push(...r.rows.filter((x) => x.block === b.block).map((x) => rowLine(x, st, lay)), blockLine(b, st));
  }
  return [...out, ...footer(r.summary, st), ...jsonl(r.rows, r.blocks, r.summary)].join('\n');
};

describe('audit over real fixture blocks (offline replay)', () => {
  it('classifies each real branch the chain produced', async () => {
    const r = await audit();
    const v = Object.fromEntries(r.rows.map((x) => [x.block, x.verdict]));
    expect(v[34256368]).toBe('APPROVED_TARGET_REVERTED'); // status 0, QuotaReserved present, vault still paid
    expect(v[34256492]).toBe('SPONSORED_OK');
    expect(v[34277324]).toBe('RESERVED_WITHOUT_SPONSORED_TX');
    expect(v[34298018]).toBe('RESERVED_WITHOUT_SPONSORED_TX');
    expect(v[34314875]).toBe('RESERVED_WITHOUT_SPONSORED_TX');
    expect(v[34449210]).toBe('DECLINED_SENDER_PAID');
    expect(v[34480154]).toBe('SPONSORED_OK');
  });

  it('reconciles the vault to the wei on every fixture block (the P1a K3 spot blocks, now by the engine)', async () => {
    const r = await audit();
    for (const b of r.blocks) {
      expect(b.basis).toBe('SETTLEMENT_RECONCILED');
      expect(b.verdict).toBe('MATCHED');
      expect(b.chargedWei).toBe(b.owedWei);
    }
    const pilot = r.blocks.find((b) => b.block === 34256492)!;
    expect(pilot.owedWei).toBe(34_266_000_000_000n); // gasUsed 34,266 x 1 gwei, read from the receipt
    expect(r.summary.cleanStatement).toBe(true);
  });

  it('measures the decline: sender-paid under gasUsed x price, equation closes -> VERIFIED', async () => {
    const d = (await audit()).rows.find((x) => x.verdict === 'DECLINED_SENDER_PAID')!;
    expect(d.status).toBe(0);
    expect(d.reservedWei).toBeNull();
    expect(d.feeFormula).toBe('gasUsed');
    expect(d.senderChargeWei).toBe(27_399_000_000_000n);
    expect(d.senderBalanceDeltaWei).toBe(-27_399_000_000_000n);
    expect(d.tier).toBe('VERIFIED');
  });

  it('a sponsored tx leaves its sender balance unchanged (the "sender paid nothing" proof)', async () => {
    for (const row of (await audit()).rows.filter((x) => x.verdict === 'SPONSORED_OK' || x.verdict === 'APPROVED_TARGET_REVERTED')) {
      expect(row.senderBalanceDeltaWei).toBe(0n);
      expect(row.feeObligationWei).toBe(row.gasUsed * row.effectiveGasPrice);
      expect(row.reservedWei!).toBeGreaterThan(row.feeObligationWei!);
    }
  });

  it('budget book closes on every fixture block (before - after == reserved; last remainingWei == after)', async () => {
    const r = await audit();
    for (const b of r.blocks) for (const d of b.budgetDeltas) expect(d.ok).toBe(true);
    expect(r.summary.discrepancies.budgetRows).toBe(0);
  });

  it('direct willPay reservations stay out of the ratio and count on their own line', async () => {
    const s = (await audit()).summary;
    expect(s.directReservations).toBe(3);
    expect(s.directReservedWei).toBe(60_000_000_000_000n + 400_000_000_000_000n + 534_770_000_000_000n);
    expect(s.ratioSponsored).toBe(ratio1dp(s.sumReservedSponsoredWei, s.sumFeeObligationWei));
    expect(s.owedZeroBlocks).toBe(4); // 3 direct willPay blocks + the decline-only block
  });

  it('is deterministic: two runs render byte-identical output', async () => {
    expect(render(await audit())).toBe(render(await audit()));
  });

  it('fails CLOSED on a cache miss: lists the miss, never goes live', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'sp-fix-'));
    cpSync(FIX, dir, { recursive: true });
    const f = join(dir, 'requests.jsonl');
    const lines = readFileSync(f, 'utf8').split('\n').filter(Boolean);
    const dropped = lines.filter((l) => !(JSON.parse(l).method === 'eth_getBlockByNumber' && JSON.stringify(JSON.parse(l).params).includes('0x20ab66c')));
    expect(dropped.length).toBe(lines.length - 1);
    writeFileSync(f, dropped.join('\n') + '\n');
    const r = await audit(dir);
    expect(r.misses.length).toBe(1);
    expect(r.misses[0]!.what).toMatch(/^block 34256492/);
    expect(r.blocks.length).toBe(BLOCKS.length - 1);
  });
});

describe('discovery', () => {
  it('splits a range into windows of at most 1,000 blocks inclusive', async () => {
    const seen: [number, number][] = [];
    const f = (async (_u: unknown, init: { body: string }) => {
      const b = JSON.parse(init.body);
      const [from, to] = [Number(BigInt(b.params[0].fromBlock)), Number(BigInt(b.params[0].toBlock))];
      seen.push([from, to]);
      return { status: 200, text: async () => JSON.stringify({ jsonrpc: '2.0', id: b.id, result: [] }) };
    }) as unknown as typeof fetch;
    const chain = new Chain(new Rpc({ fetchImpl: f, sleep: async () => {} }));
    const r = await chain.quotaLogs(CHALLENGE_SPONSOR, 34_256_218, 34_360_217);
    expect(LOG_WINDOW).toBe(1000);
    expect(r.windows).toBe(104);
    expect(seen[0]).toEqual([34_256_218, 34_257_217]);
    expect(seen.at(-1)).toEqual([34_359_218, 34_360_217]);
    expect(seen.every(([a, b]) => b - a + 1 <= 1000)).toBe(true);
    expect(seen.reduce((n, [a, b]) => n + (b - a + 1), 0)).toBe(104_000);
  });
});

describe('util', () => {
  it('groups wei and rounds the ratio half-up to one decimal with bigint maths', () => {
    expect(groupWei(34_266_000_000_000n)).toBe('34_266_000_000_000');
    expect(groupWei(0n)).toBe('0');
    expect(ratio1dp(534_770n, 34_266n)).toBe('15.6');
    expect(ratio1dp(1n, 3n)).toBe('0.3');
    expect(ratio1dp(5n, 2n)).toBe('2.5');
    expect(ratio1dp(1n, 0n)).toBeNull();
  });
});

describe('engine robustness', () => {
  it('a block the node cannot return is a recorded miss, not a crash that loses the other blocks', async () => {
    const f = (async (_u: unknown, init: { body: string }) => {
      const b = JSON.parse(init.body);
      return { status: 200, text: async () => JSON.stringify({ jsonrpc: '2.0', id: b.id, result: null }) };
    }) as unknown as typeof fetch;
    const r = await runAudit({ chain: new Chain(new Rpc({ fetchImpl: f, sleep: async () => {} })), sponsor: CHALLENGE_SPONSOR, blocks: [111, 222] });
    expect(r.misses.map((m) => m.what)).toEqual(['block 111: not found (pruned or not yet available)', 'block 222: not found (pruned or not yet available)']);
    expect(r.blocks).toEqual([]);
    expect(r.summary.cleanStatement).toBe(false); // nothing reconciled is never "0 wei unexplained"
  });

  it('--sender scope: the books cover whole blocks, only the ledger rows are filtered', async () => {
    const sender = '0x15f9ee19fd0f3abd810a67d756eee494989cb092';
    const all = await audit();
    const scoped = await runAudit({ chain: new Chain(new Rpc({ cacheDir: FIX, replay: true })), sponsor: CHALLENGE_SPONSOR, blocks: BLOCKS, sender });
    expect(scoped.rows.every((r) => r.sender === sender)).toBe(true);
    expect(scoped.rows.length).toBeLessThan(all.rows.length);
    expect(scoped.summary.outcomes.SPONSORED_OK).toBe(all.summary.outcomes.SPONSORED_OK); // counted over all rows
    expect(scoped.summary.scopeSender).toBe(sender);
  });
});
