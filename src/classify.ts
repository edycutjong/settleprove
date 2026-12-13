/**
 * Pure classifier: one transaction + its receipt -> a TxRow, plus the per-block write-candidate scan.
 * Nothing here touches the network. Rules are architecture.md "Per-tx verdict".
 */
import { QUOTA_RESERVED_TOPIC, SELECTORS } from './abi.js';
import type { Hex, QuotaReservedEvent, RpcBlock, RpcLog, RpcReceipt, RpcTx, TxRow, WriteCandidate } from './types.js';
import { big, num, sameAddr, topicAddr } from './util.js';

export interface ClassifyCtx {
  sponsor: Hex;
  registry: Hex;
  baseFeePerGas: bigint | null;
}

export const selectorOf = (input: string): Hex | null => (input.length >= 10 ? (input.slice(0, 10).toLowerCase() as Hex) : null);

/** Decode every `QuotaReserved` the sponsor emitted in a receipt (indexed: sender, nonce; data: reservedWei, remainingWei). */
export function quotaEvents(logs: RpcLog[], sponsor: string): QuotaReservedEvent[] {
  const out: QuotaReservedEvent[] = [];
  for (const l of logs) {
    if (!sameAddr(l.address, sponsor) || l.topics[0]?.toLowerCase() !== QUOTA_RESERVED_TOPIC.toLowerCase() || l.topics.length !== 3) continue;
    const d = l.data.replace(/^0x/, '');
    // same shape rule as malformedQuotaLogs (hex charset included), so a skipped log is always counted there
    if (!/^[0-9a-fA-F]{128}$/.test(d) || !l.topics.every((t) => /^0x[0-9a-fA-F]{64}$/.test(t))) continue;
    out.push({
      sender: topicAddr(l.topics[1]!),
      nonce: BigInt(l.topics[2]!),
      reservedWei: BigInt('0x' + d.slice(0, 64)),
      remainingWei: BigInt('0x' + d.slice(64)),
      txHash: l.transactionHash,
      logIndex: num(l.logIndex),
    });
  }
  return out;
}

/** Count logs from the sponsor that carry the QuotaReserved topic but do not decode (wrong topic count or data length).
 * They are never dropped silently: a row with one is UNRESOLVED, never a decline concluded from "no QuotaReserved". */
export function malformedQuotaLogs(logs: RpcLog[], sponsor: string): number {
  let n = 0;
  for (const l of logs) {
    if (!sameAddr(l.address, sponsor) || l.topics[0]?.toLowerCase() !== QUOTA_RESERVED_TOPIC.toLowerCase()) continue;
    if (l.topics.length !== 3 || !/^(0x)?[0-9a-fA-F]{128}$/.test(l.data) || !l.topics.every((t) => /^0x[0-9a-fA-F]{64}$/.test(t))) n++;
  }
  return n;
}

/** Receipt status as a quantity: 0x0 / 0x1 in any valid hex form; anything else is null (the row is not classified on it). */
export function receiptStatus(raw: string | undefined | null): 0 | 1 | null {
  if (typeof raw !== 'string' || !/^0x[0-9a-fA-F]+$/.test(raw)) return null;
  const v = BigInt(raw);
  return v === 1n ? 1 : v === 0n ? 0 : null;
}

/** effectiveGasPrice from the receipt, or computed from the block base fee and the tx's fee caps (tier INFERRED). */
export function effectivePrice(tx: RpcTx, receipt: RpcReceipt, baseFee: bigint | null): { price: bigint; source: 'receipt' | 'computed' } | null {
  if (receipt.effectiveGasPrice !== undefined) return { price: big(receipt.effectiveGasPrice), source: 'receipt' };
  if (baseFee !== null && tx.maxFeePerGas !== undefined && tx.maxPriorityFeePerGas !== undefined) {
    const tip = big(tx.maxPriorityFeePerGas);
    const room = big(tx.maxFeePerGas) - baseFee;
    return { price: baseFee + (tip < room ? tip : room), source: 'computed' };
  }
  if (tx.gasPrice !== undefined) return { price: big(tx.gasPrice), source: 'computed' };
  return null;
}

/** Classify one tx. Returns null when the tx neither names the sponsor as payer nor emitted its QuotaReserved. */
export function classifyTx(tx: RpcTx, receipt: RpcReceipt, block: number, ctx: ClassifyCtx): TxRow | null {
  const is53 = tx.type.toLowerCase() === '0x53';
  const named = is53 && sameAddr(tx.payer, ctx.sponsor);
  const events = quotaEvents(receipt.logs, ctx.sponsor);
  const malformed = malformedQuotaLogs(receipt.logs, ctx.sponsor);
  if (!named && events.length === 0 && malformed === 0) return null;

  const notes: string[] = [];
  const price = effectivePrice(tx, receipt, ctx.baseFeePerGas);
  const statusQty = receiptStatus(receipt.status);
  const status = statusQty; // null routes the row to UNRESOLVED below
  const gasUsed = big(receipt.gasUsed);
  let tier: TxRow['tier'] = 'VERIFIED';
  let priceTier: TxRow['tier'] = 'VERIFIED'; // applies only to rows whose verdict needs the price (approved sponsored txs)
  if (price === null) {
    notes.push('effectiveGasPrice unavailable');
    priceTier = 'UNOBSERVABLE';
  } else if (price.source === 'computed') {
    notes.push('effectiveGasPrice computed');
    priceTier = 'INFERRED';
  }

  const mine = events.filter((e) => sameAddr(e.sender, tx.from) && e.nonce === big(tx.nonce));
  const reserved = (es: QuotaReservedEvent[]): bigint | null => (es.length ? es.reduce((a, e) => a + e.reservedWei, 0n) : null);
  const lastRemaining = (es: QuotaReservedEvent[]): bigint | null => (es.length ? [...es].sort((a, b) => a.logIndex - b.logIndex).at(-1)!.remainingWei : null);

  let verdict: TxRow['verdict'];
  let reservedWei: bigint | null;
  let remainingWei: bigint | null;
  if (statusQty === null || malformed > 0) {
    verdict = 'UNRESOLVED';
    reservedWei = reserved(events);
    remainingWei = lastRemaining(events);
    if (statusQty === null) notes.push(`receipt status ${receipt.status} is not 0 or 1`);
    if (malformed > 0) notes.push(`${malformed} QuotaReserved log(s) from the sponsor do not decode (topic count or data length)`);
    tier = 'UNOBSERVABLE';
  } else if (named && mine.length > 0 && mine.length === events.length) {
    verdict = status === 1 ? 'SPONSORED_OK' : 'APPROVED_TARGET_REVERTED';
    reservedWei = reserved(mine);
    remainingWei = lastRemaining(mine);
  } else if (named && events.length === 0 && status === 0) {
    verdict = 'DECLINED_SENDER_PAID';
    reservedWei = null;
    remainingWei = null;
    tier = 'INFERRED'; // absence of a log; the sender balance equation can upgrade it
  } else if (!is53 && events.length > 0 && events.every((e) => sameAddr(e.sender, tx.from))) {
    // a plain tx is attributed only the reservations made for its own sender; another sender's event stays UNRESOLVED
    verdict = 'RESERVED_WITHOUT_SPONSORED_TX';
    reservedWei = reserved(events);
    remainingWei = lastRemaining(events);
  } else {
    verdict = 'UNRESOLVED';
    reservedWei = reserved(events);
    remainingWei = lastRemaining(events);
    if (named && status === 1 && events.length === 0) notes.push('status 1, names the sponsor, but no QuotaReserved');
    else if (!is53 && events.length > 0) notes.push('a plain tx whose receipt carries QuotaReserved for another sender');
    else if (events.length > 0 && mine.length !== events.length) notes.push('QuotaReserved sender/nonce does not match the tx');
    else notes.push('matches no verdict rule');
    tier = 'UNOBSERVABLE';
  }

  let approved = verdict === 'SPONSORED_OK' || verdict === 'APPROVED_TARGET_REVERTED';
  const gasPrice = price?.price ?? 0n;
  if (approved) tier = priceTier;
  // invariant 3: settlement never exceeds the reservation cap; a violation means a misparse, so the row is not trusted
  if (price && tx.maxFeePerGas !== undefined && gasUsed * price.price > big(tx.gas) * big(tx.maxFeePerGas)) {
    notes.push('invariant 3 violated: gasUsed x effectiveGasPrice exceeds gasLimit x maxFeePerGas (misparse)');
    verdict = 'UNRESOLVED';
    tier = 'UNOBSERVABLE';
  }
  if (verdict === 'UNRESOLVED') { tier = 'UNOBSERVABLE'; approved = false; }
  return {
    kind: 'tx',
    hash: tx.hash,
    block,
    index: num(tx.transactionIndex),
    sender: tx.from.toLowerCase() as Hex,
    type: tx.type,
    payer: tx.payer ? (tx.payer.toLowerCase() as Hex) : null,
    to: tx.to ? (tx.to.toLowerCase() as Hex) : null,
    selector: selectorOf(tx.input),
    input: tx.input,
    status,
    gasLimit: big(tx.gas),
    maxFeePerGas: tx.maxFeePerGas !== undefined ? big(tx.maxFeePerGas) : null,
    gasUsed,
    effectiveGasPrice: gasPrice,
    effectiveGasPriceSource: price?.source ?? 'unavailable',
    feeObligationWei: approved && verdict !== 'UNRESOLVED' && price ? gasUsed * gasPrice : null,
    reservedWei,
    remainingWei,
    verdict,
    tier,
    senderBalanceDeltaWei: null,
    senderChargeWei: null,
    feeFormula: null,
    notes,
  };
}

const NOT_WRITES = new Set<string>([SELECTORS.willPay.toLowerCase(), SELECTORS.checkPayment.toLowerCase()]);

/**
 * Vault-write candidates (architecture.md): a tx whose `to` is the registry; a tx to the sponsor whose selector is not
 * willPay/checkPayment; any tx whose receipt carries a log EMITTED BY the registry. Traces are disabled, so this is a
 * premise drawn from observable signals, never proof that no write happened.
 */
export function findWriteCandidates(block: RpcBlock, receipts: Map<string, RpcReceipt>, ctx: ClassifyCtx): WriteCandidate[] {
  const out: WriteCandidate[] = [];
  for (const tx of block.transactions) {
    const sel = selectorOf(tx.input);
    let reason: WriteCandidate['reason'] | null = null;
    if (sameAddr(tx.to, ctx.registry)) reason = 'to-registry';
    else if (sameAddr(tx.to, ctx.sponsor) && !(sel !== null && NOT_WRITES.has(sel))) reason = 'sponsor-call';
    else if (receipts.get(tx.hash.toLowerCase())?.logs.some((l) => sameAddr(l.address, ctx.registry))) reason = 'registry-log';
    if (reason) out.push({ hash: tx.hash, selector: sel, reason });
  }
  return out;
}

/** A tx that names the sponsor but whose receipt could not be read: the spec makes it UNRESOLVED, never silently absent. */
export function unresolvedNoReceipt(tx: RpcTx, block: number): TxRow {
  return {
    kind: 'tx', hash: tx.hash, block, index: num(tx.transactionIndex), sender: tx.from.toLowerCase() as Hex, type: tx.type,
    payer: tx.payer ? (tx.payer.toLowerCase() as Hex) : null, to: tx.to ? (tx.to.toLowerCase() as Hex) : null, selector: selectorOf(tx.input), input: tx.input,
    status: null, gasLimit: big(tx.gas), maxFeePerGas: tx.maxFeePerGas !== undefined ? big(tx.maxFeePerGas) : null, gasUsed: 0n, effectiveGasPrice: 0n,
    effectiveGasPriceSource: 'unavailable', feeObligationWei: null, reservedWei: null, remainingWei: null, verdict: 'UNRESOLVED', tier: 'UNOBSERVABLE',
    senderBalanceDeltaWei: null, senderChargeWei: null, feeFormula: null, notes: ['receipt missing'],
  };
}
