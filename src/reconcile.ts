/**
 * Pure reconciliation: sender balance equation (architecture invariant 4), per-block vault verdict
 * (invariant 1, EIP settlement `charged = min(owed, L_prev, L_final)`), budget book (invariant 2) and the run summary.
 * No network, no wall-clock: identical inputs give identical records, which is what makes `--replay` byte-exact.
 */
import type {
  BlockRecord, BlockVerdict, BudgetDelta, FeeFormula, Hex, QuotaReservedEvent, RpcReceipt, RpcTx, Tier, TxRow, WriteCandidate,
} from './types.js';
import { big, ratio1dp, sameAddr } from './util.js';
import { receiptStatus } from './classify.js';

/** Per-block vault verdict for one sponsor. `vaultBefore`/`vaultAfter` are `lockedBalanceOf` at N-1 and N (null = unreadable). */
export function reconcileBlock(p: {
  block: number;
  rows: TxRow[];
  vaultBefore: bigint | null;
  vaultAfter: bigint | null;
  writeCandidates: WriteCandidate[];
  budgetDeltas: BudgetDelta[];
  otherTxs: BlockRecord['otherTxs'];
  sponsorAdminTx: boolean;
  /** a tx of the block had no readable receipt: the receipts cannot be trusted to be complete */
  incomplete?: boolean;
}): BlockRecord {
  const approved = p.rows.filter((r) => r.verdict === 'SPONSORED_OK' || r.verdict === 'APPROVED_TARGET_REVERTED');
  const unpriced = approved.some((r) => r.feeObligationWei === null);
  const owed = approved.reduce((a, r) => a + (r.feeObligationWei ?? 0n), 0n);
  const base = {
    kind: 'block' as const,
    block: p.block,
    owedWei: owed,
    writeCandidates: p.writeCandidates,
    budgetDeltas: p.budgetDeltas,
    otherTxs: p.otherTxs,
    sponsorAdminTx: p.sponsorAdminTx,
  };
  const tier: Tier = approved.every((r) => r.effectiveGasPriceSource === 'receipt') ? 'VERIFIED' : 'INFERRED';
  if (unpriced) {
    return { ...base, basis: 'UNOBSERVABLE', vaultBefore: p.vaultBefore, vaultAfter: p.vaultAfter, chargedWei: null, residualWei: null, verdict: null, tier: 'UNOBSERVABLE', owedZero: false };
  }
  if (p.vaultBefore === null || p.vaultAfter === null || p.incomplete) {
    return { ...base, basis: 'RECEIPT_ONLY', vaultBefore: p.vaultBefore, vaultAfter: p.vaultAfter, chargedWei: null, residualWei: null, verdict: null, tier: 'INFERRED', owedZero: false };
  }
  const charged = p.vaultBefore - p.vaultAfter;
  const residual = charged - owed;
  let verdict: BlockVerdict;
  if (p.writeCandidates.length > 0) verdict = 'NOT_RECONCILABLE';
  else if (charged === owed) verdict = 'MATCHED';
  else if (owed > p.vaultBefore && charged === p.vaultBefore) verdict = 'PARTIAL_DEBIT';
  else verdict = 'UNEXPLAINED';
  return { ...base, basis: 'SETTLEMENT_RECONCILED', vaultBefore: p.vaultBefore, vaultAfter: p.vaultAfter, chargedWei: charged, residualWei: residual, verdict, tier, owedZero: owed === 0n && verdict === 'MATCHED' };
}

/** Invariant 2 for one sender in one block. `events` are that sender's QuotaReserved logs in the block. */
export function budgetDelta(sender: Hex, before: bigint | null, after: bigint | null, events: QuotaReservedEvent[]): BudgetDelta {
  const reserved = events.reduce((a, e) => a + e.reservedWei, 0n);
  if (before === null || after === null) return { sender, beforeWei: before, afterWei: after, reservedWei: reserved, ok: null };
  let ok = before - after === reserved;
  if (events.length > 0) {
    const last = [...events].sort((a, b) => a.logIndex - b.logIndex).at(-1)!;
    if (last.remainingWei !== after) ok = false;
  }
  return { sender, beforeWei: before, afterWei: after, reservedWei: reserved, ok };
}

export interface SenderEquation {
  deltaWei: bigint;
  /** which fee formula closed the equation for the sender-paid txs (null when there was nothing sender-paid) */
  formula: FeeFormula | null;
  closed: boolean;
  /** per sender-paid tx hash: the charge under the closing formula (the gasUsed shape when the equation is open) */
  charges: Map<string, bigint>;
}

/**
 * Invariant 4: balance(S)[N] - balance(S)[N-1] == -(sender-paid fees) - (value of S's status-1 txs), solved against
 * both fee formulas (`gasUsed` x price and `gasLimit` x price). A sponsored tx adds 0 to the fee side.
 * `ambiguous` is true when S has a type-0x53 tx whose payer is not the audited sponsor and that failed: whether its
 * sender paid is unknowable here, so the equation is not attempted.
 */
export function solveSenderEquation(sender: string, txs: RpcTx[], receipts: Map<string, RpcReceipt>, rowsByHash: Map<string, TxRow>, sponsor: string, before: bigint, after: bigint): SenderEquation | null {
  const mine = txs.filter((t) => sameAddr(t.from, sender));
  let values = 0n;
  const paid: { hash: string; used: bigint; limit: bigint; price: bigint }[] = [];
  for (const t of mine) {
    const r = receipts.get(t.hash.toLowerCase());
    if (!r) return null;
    const is53 = t.type.toLowerCase() === '0x53';
    const status1 = receiptStatus(r.status) === 1; // one status parser for the whole engine
    if (status1) values += big(t.value);
    const row = rowsByHash.get(t.hash.toLowerCase());
    const sponsoredByUs = row && (row.verdict === 'SPONSORED_OK' || row.verdict === 'APPROVED_TARGET_REVERTED');
    let senderPays: boolean;
    if (!is53) senderPays = true;
    else if (sameAddr(t.payer, sponsor)) {
      if (sponsoredByUs) senderPays = false;
      else if (row?.verdict === 'DECLINED_SENDER_PAID') senderPays = true;
      else return null; // UNRESOLVED: who paid is not known, so the equation is not attempted
    }
    else if (sameAddr(t.payer, t.from)) senderPays = true;
    else if (status1) senderPays = false; // another sponsor settled it
    else return null; // another payer's failed tx: unknowable
    if (senderPays) {
      const price = r.effectiveGasPrice !== undefined ? big(r.effectiveGasPrice) : null;
      if (price === null) return null;
      paid.push({ hash: t.hash.toLowerCase(), used: big(r.gasUsed), limit: big(t.gas), price });
    }
  }
  const delta = after - before;
  const sum = (f: 'used' | 'limit'): bigint => paid.reduce((a, p) => a + p[f] * p.price, 0n);
  const closesUsed = delta === -(sum('used') + values);
  const closesLimit = delta === -(sum('limit') + values);
  const formula: FeeFormula | null = paid.length === 0 ? null : closesUsed ? 'gasUsed' : closesLimit ? 'gasLimit' : 'neither';
  const use: 'used' | 'limit' = formula === 'gasLimit' ? 'limit' : 'used';
  return {
    deltaWei: delta,
    formula,
    closed: closesUsed || closesLimit,
    charges: new Map(paid.map((p) => [p.hash, p[use] * p.price])),
  };
}

/** A decline's "the sender paid N wei" is a claim only when the sender balance equation closed on a receipt price (tier VERIFIED). */
export const declinePaymentProved = (r: TxRow): boolean =>
  r.verdict === 'DECLINED_SENDER_PAID' && r.tier === 'VERIFIED' && r.senderChargeWei !== null && (r.feeFormula === 'gasUsed' || r.feeFormula === 'gasLimit');

/** Apply the solved equation to a sender's rows: measured charge, formula and the tier upgrade/downgrade of the spec. */
export function applyEquation(rows: TxRow[], eq: SenderEquation | null): void {
  for (const r of rows) {
    if (eq === null) {
      if (r.tier === 'VERIFIED') r.tier = 'INFERRED';
      r.notes.push('sender balance equation not attempted (balance unread or another payer involved)');
      continue;
    }
    r.senderBalanceDeltaWei = eq.deltaWei;
    r.senderEquationClosed = eq.closed;
    const charge = eq.charges.get(r.hash.toLowerCase());
    if (charge !== undefined) {
      r.senderChargeWei = charge;
      r.feeFormula = eq.formula;
    }
    if (eq.closed) {
      if (r.verdict === 'DECLINED_SENDER_PAID' && r.effectiveGasPriceSource === 'receipt') r.tier = 'VERIFIED';
    } else {
      if (r.tier === 'VERIFIED') r.tier = 'INFERRED';
      r.notes.push('sender balance equation does not close');
    }
  }
}

export interface Summary {
  kind: 'summary';
  sponsor: Hex;
  from: number | null;
  to: number | null;
  blocksScanned: number;
  activityBlocks: number;
  /** blocks with owed > 0 */
  sponsoredBlocks: number;
  matched: number;
  partialDebit: number;
  notReconcilable: number;
  unexplained: number;
  owedZeroBlocks: number;
  receiptOnlyBlocks: number;
  unobservableBlocks: number;
  /** over MATCHED blocks with basis SETTLEMENT_RECONCILED (so the two are equal by construction when every counted block matched) */
  sumChargedWei: bigint;
  sumOwedWei: bigint;
  /** owed minus charged over PARTIAL_DEBIT blocks (the EIP short-vault rule: the vault paid what it held), stated, never folded in */
  partialShortfallWei: bigint;
  unexplainedResidualWei: bigint;
  sumReservedSponsoredWei: bigint;
  sumFeeObligationWei: bigint;
  ratioSponsored: string | null;
  directReservedWei: bigint;
  directReservations: number;
  outcomes: { SPONSORED_OK: number; APPROVED_TARGET_REVERTED: number; DECLINED_SENDER_PAID: { verified: number; inferred: number }; RESERVED_WITHOUT_SPONSORED_TX: number; UNRESOLVED: number };
  tiers: { VERIFIED: number; INFERRED: number; UNOBSERVABLE: number };
  discrepancies: { unexplainedBlocks: number; budgetRows: number; docVsChainRows: number };
  /** budget mismatches in blocks where the sponsor also received an admin call: not counted as discrepancies, never certified clean */
  adminBlockBudgetRows: number;
  /** true only when the "0 wei unexplained" statement is allowed (architecture.md) */
  cleanStatement: boolean;
  cleanBlockers: string[];
  /** the approved row with the highest reserved/obligation ratio (feeds the `next` footer line) */
  /** set when discovery was filtered to one sender: the footer states that only those blocks were read */
  scopeSender: Hex | null;
  topRatioRow: { hash: Hex; to: Hex | null; sender: Hex; input: Hex; reservedWei: bigint; feeObligationWei: bigint } | null;
}

export function summarize(p: { sponsor: Hex; from: number | null; to: number | null; blocksScanned: number; rows: TxRow[]; blocks: BlockRecord[]; scopeSender?: Hex | null }): Summary {
  const { rows, blocks } = p;
  const approved = rows.filter((r) => r.verdict === 'SPONSORED_OK' || r.verdict === 'APPROVED_TARGET_REVERTED');
  const direct = rows.filter((r) => r.verdict === 'RESERVED_WITHOUT_SPONSORED_TX');
  const decl = rows.filter((r) => r.verdict === 'DECLINED_SENDER_PAID');
  const settled = blocks.filter((b) => b.basis === 'SETTLEMENT_RECONCILED');
  const counted = settled.filter((b) => b.verdict === 'MATCHED');
  const partial = settled.filter((b) => b.verdict === 'PARTIAL_DEBIT');
  const priced = approved.filter((r) => r.feeObligationWei !== null);
  const sumReserved = priced.reduce((a, r) => a + (r.reservedWei ?? 0n), 0n);
  const sumObl = priced.reduce((a, r) => a + (r.feeObligationWei ?? 0n), 0n);
  const budgetRows = blocks.reduce((a, b) => a + b.budgetDeltas.filter((d) => d.ok === false && !b.sponsorAdminTx).length, 0);
  const adminBlockBudgetRows = blocks.reduce((a, b) => a + b.budgetDeltas.filter((d) => d.ok === false && b.sponsorAdminTx).length, 0);
  const unexplained = blocks.filter((b) => b.verdict === 'UNEXPLAINED');
  const tiers = { VERIFIED: 0, INFERRED: 0, UNOBSERVABLE: 0 };
  for (const r of rows) tiers[r.tier]++;
  const unresolved = rows.filter((r) => r.verdict === 'UNRESOLVED').length;
  const blockers: string[] = [];
  if (blocks.some((b) => b.basis !== 'SETTLEMENT_RECONCILED')) blockers.push('a block is RECEIPT_ONLY or UNOBSERVABLE');
  if (blocks.some((b) => b.verdict !== null && b.verdict !== 'MATCHED' && b.verdict !== 'PARTIAL_DEBIT')) blockers.push('a block is NOT_RECONCILABLE or UNEXPLAINED');
  if (unresolved > 0) blockers.push('an UNRESOLVED tx row');
  if (budgetRows > 0) blockers.push('a budget-book discrepancy');
  if (adminBlockBudgetRows > 0) blockers.push('a budget mismatch in a block with a sponsor admin call (may be the admin changing the budget)');
  if (blocks.some((b) => b.budgetDeltas.some((d) => d.ok === null))) blockers.push('a budget could not be read');
  if (blocks.length === 0) blockers.push('no activity block was reconciled');
  let top: Summary['topRatioRow'] = null;
  // only calls that SUCCEEDED can be re-sized (`size` bisects a succeeding call; a reverted one has no smallest gas)
  for (const r of approved.filter((x) => x.verdict === 'SPONSORED_OK')) {
    if (r.reservedWei === null || r.feeObligationWei === null || r.feeObligationWei === 0n) continue;
    if (top === null || r.reservedWei * top.feeObligationWei > top.reservedWei * r.feeObligationWei) {
      top = { hash: r.hash, to: r.to, sender: r.sender, input: r.input, reservedWei: r.reservedWei, feeObligationWei: r.feeObligationWei };
    }
  }
  return {
    kind: 'summary',
    sponsor: p.sponsor,
    from: p.from,
    to: p.to,
    blocksScanned: p.blocksScanned,
    activityBlocks: blocks.length,
    sponsoredBlocks: blocks.filter((b) => b.owedWei > 0n).length,
    matched: blocks.filter((b) => b.verdict === 'MATCHED' && b.owedWei > 0n).length,
    partialDebit: blocks.filter((b) => b.verdict === 'PARTIAL_DEBIT').length,
    notReconcilable: blocks.filter((b) => b.verdict === 'NOT_RECONCILABLE').length,
    unexplained: unexplained.length,
    owedZeroBlocks: blocks.filter((b) => b.owedZero).length,
    receiptOnlyBlocks: blocks.filter((b) => b.basis === 'RECEIPT_ONLY').length,
    unobservableBlocks: blocks.filter((b) => b.basis === 'UNOBSERVABLE').length,
    sumChargedWei: counted.filter((b) => b.owedWei > 0n).reduce((a, b) => a + (b.chargedWei ?? 0n), 0n),
    sumOwedWei: counted.filter((b) => b.owedWei > 0n).reduce((a, b) => a + b.owedWei, 0n),
    partialShortfallWei: partial.reduce((a, b) => a + (b.owedWei - (b.chargedWei ?? 0n)), 0n),
    unexplainedResidualWei: unexplained.reduce((a, b) => a + (b.residualWei! < 0n ? -b.residualWei! : b.residualWei!), 0n),
    sumReservedSponsoredWei: sumReserved,
    sumFeeObligationWei: sumObl,
    ratioSponsored: ratio1dp(sumReserved, sumObl),
    directReservedWei: direct.reduce((a, r) => a + (r.reservedWei ?? 0n), 0n),
    directReservations: direct.length,
    outcomes: {
      SPONSORED_OK: rows.filter((r) => r.verdict === 'SPONSORED_OK').length,
      APPROVED_TARGET_REVERTED: rows.filter((r) => r.verdict === 'APPROVED_TARGET_REVERTED').length,
      DECLINED_SENDER_PAID: { verified: decl.filter((r) => r.tier === 'VERIFIED').length, inferred: decl.filter((r) => r.tier !== 'VERIFIED').length },
      RESERVED_WITHOUT_SPONSORED_TX: direct.length,
      UNRESOLVED: unresolved,
    },
    tiers,
    // one doc-vs-chain row: the bundled EIP text says a declined tx MUST NOT be included; the chain includes it
    discrepancies: { unexplainedBlocks: unexplained.length, budgetRows, docVsChainRows: decl.length > 0 ? 1 : 0 },
    adminBlockBudgetRows,
    cleanStatement: blockers.length === 0,
    cleanBlockers: blockers,
    scopeSender: p.scopeSender ?? null,
    topRatioRow: top,
  };
}
