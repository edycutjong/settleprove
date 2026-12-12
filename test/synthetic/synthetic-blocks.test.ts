/**
 * SYNTHETIC by construction (chain has not produced these branches): the per-block verdict arithmetic and the
 * negative control. No README or proof line may cite these as chain evidence.
 */
import { describe, expect, it } from 'vitest';
import { QUOTA_RESERVED_TOPIC } from '../../src/abi.js';
import { classifyTx, unresolvedNoReceipt } from '../../src/classify.js';
import { budgetDelta, reconcileBlock, solveSenderEquation, summarize } from '../../src/reconcile.js';
import { footer } from '../../src/report.js';
import type { Hex, TxRow, WriteCandidate } from '../../src/types.js';

const SPONSOR = '0xfa219f1493d5ee63cebc266327e40f0a299d431b' as Hex;

function row(over: Partial<TxRow> = {}): TxRow {
  return {
    kind: 'tx', hash: '0x' + '11'.repeat(32) as Hex, block: 100, index: 0, sender: '0x' + '22'.repeat(20) as Hex, type: '0x53' as Hex,
    payer: SPONSOR, to: '0x' + '33'.repeat(20) as Hex, selector: '0xa444f5e9' as Hex, input: '0xa444f5e9' as Hex, status: 1, gasLimit: 50000n, maxFeePerGas: 1000000000n,
    gasUsed: 300n, effectiveGasPrice: 1n, effectiveGasPriceSource: 'receipt', feeObligationWei: 300n, reservedWei: 5000n, remainingWei: 0n,
    verdict: 'SPONSORED_OK', tier: 'VERIFIED', senderBalanceDeltaWei: 0n, senderChargeWei: null, feeFormula: null, notes: [], ...over,
  };
}
const block = (p: { before: bigint | null; after: bigint | null; owed?: bigint; w?: WriteCandidate[] }) =>
  reconcileBlock({ block: 100, rows: [row({ feeObligationWei: p.owed ?? 300n })], vaultBefore: p.before, vaultAfter: p.after, writeCandidates: p.w ?? [], budgetDeltas: [], otherTxs: [], sponsorAdminTx: false });

describe('synthetic block verdicts (EIP settlement: charged = min(owed, L_prev, L_final))', () => {
  it('MATCHED when no write candidate and charged == owed', () => {
    const b = block({ before: 1000n, after: 700n });
    expect(b.verdict).toBe('MATCHED');
    expect(b.residualWei).toBe(0n);
    expect(b.tier).toBe('VERIFIED');
  });

  it('PARTIAL_DEBIT: vault emptied, owed 500 > L_prev 300, charged == L_prev (no write)', () => {
    const b = block({ before: 300n, after: 0n, owed: 500n });
    expect(b.verdict).toBe('PARTIAL_DEBIT');
    expect(b.chargedWei).toBe(300n);
    expect(b.residualWei).toBe(-200n);
  });

  it('EIP case (L_prev, L_final, owed) = (1000, 0, 300): a same-block write makes the block NOT_RECONCILABLE, never matched', () => {
    const w: WriteCandidate[] = [{ hash: ('0x' + 'ab'.repeat(32)) as Hex, selector: '0x12345678' as Hex, reason: 'to-registry' }];
    const b = block({ before: 1000n, after: 0n, owed: 300n, w });
    expect(b.verdict).toBe('NOT_RECONCILABLE');
    expect(b.residualWei).toBe(700n); // observed delta 1000 minus owed 300, printed with the candidate, not explained
    expect(b.writeCandidates).toHaveLength(1);
  });

  it('NEGATIVE CONTROL: no write candidate and a delta that fits neither rule is UNEXPLAINED', () => {
    const b = block({ before: 1000n, after: 650n, owed: 300n }); // vault paid 350, owed 300
    expect(b.verdict).toBe('UNEXPLAINED');
    expect(b.residualWei).toBe(50n);
  });

  it('NEGATIVE CONTROL: the vault moved although nothing was owed -> UNEXPLAINED, not "owed = 0"', () => {
    const b = reconcileBlock({ block: 5, rows: [], vaultBefore: 1000n, vaultAfter: 900n, writeCandidates: [], budgetDeltas: [], otherTxs: [], sponsorAdminTx: false });
    expect(b.verdict).toBe('UNEXPLAINED');
    expect(b.owedZero).toBe(false);
  });

  it('an unreadable vault gives RECEIPT_ONLY with no verdict, never a MATCHED', () => {
    const b = block({ before: null, after: 700n });
    expect(b.basis).toBe('RECEIPT_ONLY');
    expect(b.verdict).toBeNull();
  });

  it('an approved row without a fee price makes the block UNOBSERVABLE', () => {
    const b = reconcileBlock({ block: 1, rows: [row({ feeObligationWei: null })], vaultBefore: 10n, vaultAfter: 0n, writeCandidates: [], budgetDeltas: [], otherTxs: [], sponsorAdminTx: false });
    expect(b.basis).toBe('UNOBSERVABLE');
    expect(b.verdict).toBeNull();
  });

  it('a computed effectiveGasPrice drops the block tier to INFERRED', () => {
    const b = reconcileBlock({ block: 1, rows: [row({ effectiveGasPriceSource: 'computed' })], vaultBefore: 1000n, vaultAfter: 700n, writeCandidates: [], budgetDeltas: [], otherTxs: [], sponsorAdminTx: false });
    expect(b.verdict).toBe('MATCHED');
    expect(b.tier).toBe('INFERRED');
  });
});

describe('summary: the "0 wei unexplained" statement is gated', () => {
  const ok = block({ before: 1000n, after: 700n });
  it('clean only when every block is MATCHED/PARTIAL_DEBIT on SETTLEMENT_RECONCILED and nothing is open', () => {
    expect(summarize({ sponsor: SPONSOR, from: 1, to: 2, blocksScanned: 2, rows: [row()], blocks: [ok] }).cleanStatement).toBe(true);
  });
  it('not clean with an UNEXPLAINED block', () => {
    const bad = block({ before: 1000n, after: 650n });
    const s = summarize({ sponsor: SPONSOR, from: 1, to: 2, blocksScanned: 2, rows: [row()], blocks: [ok, bad] });
    expect(s.cleanStatement).toBe(false);
    expect(s.unexplained).toBe(1);
    expect(s.unexplainedResidualWei).toBe(50n);
  });
  it('not clean with an UNRESOLVED row, a RECEIPT_ONLY block, or a budget row', () => {
    expect(summarize({ sponsor: SPONSOR, from: 1, to: 2, blocksScanned: 2, rows: [row({ verdict: 'UNRESOLVED', feeObligationWei: null })], blocks: [ok] }).cleanStatement).toBe(false);
    expect(summarize({ sponsor: SPONSOR, from: 1, to: 2, blocksScanned: 2, rows: [row()], blocks: [block({ before: null, after: 1n })] }).cleanStatement).toBe(false);
    const withBudget = { ...ok, budgetDeltas: [budgetDelta('0x' + '22'.repeat(20) as Hex, 100n, 90n, [])] };
    expect(summarize({ sponsor: SPONSOR, from: 1, to: 2, blocksScanned: 2, rows: [row()], blocks: [withBudget] }).cleanStatement).toBe(false);
  });
  it('is not clean for an empty audit (nothing reconciled is not "0 wei unexplained")', () => {
    expect(summarize({ sponsor: SPONSOR, from: 1, to: 2, blocksScanned: 2, rows: [], blocks: [] }).cleanStatement).toBe(false);
  });
  it('ratio is sponsored-only and rounded to one decimal; direct reservations stay out of it', () => {
    const rows = [row({ reservedWei: 534_770n, feeObligationWei: 34_266n }), row({ hash: '0x' + '44'.repeat(32) as Hex, type: '0x2' as Hex, verdict: 'RESERVED_WITHOUT_SPONSORED_TX', reservedWei: 999n, feeObligationWei: null })];
    const s = summarize({ sponsor: SPONSOR, from: 1, to: 2, blocksScanned: 2, rows, blocks: [ok] });
    expect(s.ratioSponsored).toBe('15.6');
    expect(s.directReservedWei).toBe(999n);
    expect(s.directReservations).toBe(1);
  });
});

describe('budget book (invariant 2)', () => {
  const sender = ('0x' + '22'.repeat(20)) as Hex;
  const ev = (reserved: bigint, remaining: bigint, i = 0) => ({ sender, nonce: 1n, reservedWei: reserved, remainingWei: remaining, txHash: ('0x' + '11'.repeat(32)) as Hex, logIndex: i });
  it('ok when before - after == sum reserved and the last event remainingWei == after', () => {
    expect(budgetDelta(sender, 1000n, 600n, [ev(100n, 900n, 0), ev(300n, 600n, 1)]).ok).toBe(true);
  });
  it('mismatch when the delta differs or the last remainingWei disagrees', () => {
    expect(budgetDelta(sender, 1000n, 600n, [ev(100n, 900n)]).ok).toBe(false);
    expect(budgetDelta(sender, 1000n, 600n, [ev(400n, 500n)]).ok).toBe(false);
  });
  it('a sender with no events (a decline) must be unchanged; an unreadable budget is null, not ok', () => {
    expect(budgetDelta(sender, 5n, 5n, []).ok).toBe(true);
    expect(budgetDelta(sender, 5n, 4n, []).ok).toBe(false);
    expect(budgetDelta(sender, null, 4n, []).ok).toBeNull();
  });
});

describe('review round 1 fixes (synthetic inputs)', () => {
  const sender = ('0x' + '22'.repeat(20)) as Hex;
  const tx = (over: Record<string, unknown> = {}) => ({
    hash: ('0x' + '11'.repeat(32)) as Hex, from: sender, to: ('0x' + '33'.repeat(20)) as Hex, type: '0x53' as Hex, nonce: '0x1' as Hex, input: '0xa444f5e9' as Hex,
    value: '0x0' as Hex, gas: '0xc350' as Hex, maxFeePerGas: '0x3b9aca00' as Hex, maxPriorityFeePerGas: '0x0' as Hex, payer: SPONSOR, transactionIndex: '0x0' as Hex, ...over,
  });
  const qr = (sender_: string, nonce: number, reserved: bigint, remaining: bigint) => ({
    address: SPONSOR, topics: [QUOTA_RESERVED_TOPIC, ('0x' + sender_.slice(2).padStart(64, '0')) as Hex, ('0x' + nonce.toString(16).padStart(64, '0')) as Hex],
    data: ('0x' + reserved.toString(16).padStart(64, '0') + remaining.toString(16).padStart(64, '0')) as Hex, logIndex: '0x0' as Hex, transactionHash: ('0x' + '11'.repeat(32)) as Hex, blockNumber: '0x64' as Hex,
  });
  const receipt = (over: Record<string, unknown> = {}) => ({ transactionHash: ('0x' + '11'.repeat(32)) as Hex, transactionIndex: '0x0' as Hex, from: sender, to: null, status: '0x1' as Hex, gasUsed: '0x7d00' as Hex, effectiveGasPrice: '0x3b9aca00' as Hex, logs: [qr(sender, 1, 50_000_000_000_000n, 10n)], ...over });
  const ctx = { sponsor: SPONSOR, registry: ('0x' + '69'.repeat(20)) as Hex, baseFeePerGas: 1_000_000_000n };

  it('a settlement above the reservation cap (invariant 3) is a misparse: UNRESOLVED, never approved, never priced', () => {
    const row = classifyTx(tx() as any, receipt({ gasUsed: '0xffff' }) as any, 100, ctx)!; // 65,535 gas > gas limit 50,000
    expect(row.verdict).toBe('UNRESOLVED');
    expect(row.feeObligationWei).toBeNull();
    expect(row.notes.join()).toMatch(/invariant 3/);
  });

  it('a normal approved row stays SPONSORED_OK / VERIFIED with its obligation from the receipt', () => {
    const row = classifyTx(tx() as any, receipt() as any, 100, ctx)!;
    expect(row.verdict).toBe('SPONSORED_OK');
    expect(row.tier).toBe('VERIFIED');
    expect(row.feeObligationWei).toBe(32_000n * 1_000_000_000n);
  });

  it('a direct willPay row keeps tier VERIFIED even when the price is unavailable (its verdict never needs it)', () => {
    const row = classifyTx(tx({ type: '0x2', payer: undefined }) as any, receipt({ effectiveGasPrice: undefined }) as any, 100, { ...ctx, baseFeePerGas: null })!;
    expect(row.verdict).toBe('RESERVED_WITHOUT_SPONSORED_TX');
    expect(row.tier).toBe('VERIFIED');
  });

  it('an unpriced approved row is labelled unavailable (not computed) and blocks the block as UNOBSERVABLE', () => {
    const row = classifyTx(tx({ maxFeePerGas: undefined }) as any, receipt({ effectiveGasPrice: undefined }) as any, 100, { ...ctx, baseFeePerGas: null })!;
    expect(row.effectiveGasPriceSource).toBe('unavailable');
    expect(row.feeObligationWei).toBeNull();
  });

  it('a sponsor-naming tx without a receipt becomes an UNRESOLVED row, and the block drops to RECEIPT_ONLY', () => {
    const row = unresolvedNoReceipt(tx() as any, 100);
    expect(row.verdict).toBe('UNRESOLVED');
    expect(row.notes).toContain('receipt missing');
    const b = reconcileBlock({ block: 100, rows: [row], vaultBefore: 1000n, vaultAfter: 1000n, writeCandidates: [], budgetDeltas: [], otherTxs: [], sponsorAdminTx: false, incomplete: true });
    expect(b.basis).toBe('RECEIPT_ONLY');
    expect(b.verdict).toBeNull();
    expect(b.owedZero).toBe(false);
  });

  it('an UNRESOLVED sponsor-naming row is never treated as a measured sender-paid fee (equation not attempted)', () => {
    const t = tx({ gas: '0xc350' }) as any;
    const r = receipt({ logs: [], status: '0x1' }) as any; // status 1, names the sponsor, no QuotaReserved -> UNRESOLVED
    const row = classifyTx(t, r, 100, ctx)!;
    expect(row.verdict).toBe('UNRESOLVED');
    const eq = solveSenderEquation(sender, [t], new Map([[t.hash.toLowerCase(), r]]), new Map([[t.hash.toLowerCase(), row]]), SPONSOR, 100n, 90n);
    expect(eq).toBeNull();
  });

  it('an unreadable budget blocks the "0 wei unexplained" statement', () => {
    const ok = block({ before: 1000n, after: 700n });
    const unreadable = { ...ok, budgetDeltas: [budgetDelta(sender, null, 5n, [])] };
    const s = summarize({ sponsor: SPONSOR, from: 1, to: 2, blocksScanned: 2, rows: [row()], blocks: [unreadable] });
    expect(s.cleanStatement).toBe(false);
    expect(s.cleanBlockers.join()).toMatch(/budget could not be read/);
  });

  it('a sender-scoped footer says which blocks were read', () => {
    const ok = block({ before: 1000n, after: 700n });
    const s = summarize({ sponsor: SPONSOR, from: 1, to: 2, blocksScanned: 2, rows: [row()], blocks: [ok], scopeSender: sender });
    expect(footer(s, { color: false }).find((l) => l.startsWith('coverage'))).toMatch(/scope: only blocks where 0x2222/);
  });
});
