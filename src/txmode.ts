/**
 * `audit --tx <hash...>`: the reviewer mode. For each hash: read the tx from the RPC, re-derive its hash and sender from
 * the RPC's own fields (identity), classify it and its block with the SAME engine as the range audit, and print who paid,
 * how much quota was debited and why, in plain language. Read-only and keyless.
 */
import { Chain, CHALLENGE_SPONSOR, REGISTRY_DEFAULT } from './chain.js';
import { verifyRpcIdentity, type RpcTx53 } from './codec53.js';
import { runAudit } from './engine.js';
import { declinePaymentProved } from './reconcile.js';
import { identity1559 } from './prove/verify.js';
import { ReplayMiss, RpcError, type Rpc } from './rpc.js';
import type { BlockRecord, Hex, TxRow } from './types.js';
import { addrShort, groupWei, num, ratio1dp, sameAddr, short } from './util.js';

export const EXPLORER_TX = 'https://atlantic.pharosscan.xyz/tx/';

export type TxAuditState = 'ATTRIBUTED' | 'OUT_OF_SCOPE' | 'NOT_FOUND' | 'PENDING' | 'UNREADABLE';

export interface TxAudit {
  hash: Hex;
  state: TxAuditState;
  /** identity of the tx as the RPC reports it: VERIFIED only when hash and sender re-derive from the RPC's own fields */
  identity: { tier: 'VERIFIED' | 'UNOBSERVABLE'; detail: string } | null;
  sponsor: Hex | null;
  sponsorSource: 'flag' | 'tx payer field' | 'default' | null;
  row: TxRow | null;
  block: BlockRecord | null;
  txType: string | null;
  explorer: string;
  /** plain-language fee attribution (empty unless ATTRIBUTED) */
  paragraph: string[];
  /** true when nothing about this hash is a finding */
  clean: boolean;
  reasons: string[];
}

export interface TxAuditResult { audits: TxAudit[]; misses: string[] }

export const wrap = (text: string, indent: number, width = 100): string[] => {
  const out: string[] = [];
  let cur = '';
  for (const word of text.split(' ')) {
    if (cur && indent + cur.length + 1 + word.length > width) { out.push(cur); cur = word; } else cur = cur ? `${cur} ${word}` : word;
  }
  if (cur) out.push(cur);
  return out.map((l) => ' '.repeat(indent) + l);
};

/** One line that answers the three questions (who paid, quota debited, why) for a classified row. */
/** "settled" is said only when the block's vault charge was reconciled to the receipts (MATCHED). */
const vaultSettled = (b: BlockRecord | null | undefined): boolean => !!b && b.basis === 'SETTLEMENT_RECONCILED' && b.verdict === 'MATCHED';

export function answerLine(row: TxRow, sponsor: Hex, block?: BlockRecord | null): string {
  const P = addrShort(sponsor.toLowerCase());
  const S = addrShort(row.sender);
  switch (row.verdict) {
    case 'SPONSORED_OK':
    case 'APPROVED_TARGET_REVERTED': {
      const r = row.reservedWei ?? 0n;
      const o = row.feeObligationWei ?? 0n;
      const x = o > 0n ? ratio1dp(r, o) : null;
      const what = block === undefined || vaultSettled(block) ? 'that settled' : 'the receipt says the vault owes; vault settlement not reconciled';
      return `paid by the sponsor ${P} | quota debited ${groupWei(r)} wei${x ? ` (${x}x the ${groupWei(o)} wei ${what})` : ''} | ${row.verdict === 'SPONSORED_OK' ? 'approved, call succeeded' : 'approved, call reverted'}`;
    }
    case 'DECLINED_SENDER_PAID':
      return declinePaymentProved(row)
        ? `paid by the sender ${S} (${groupWei(row.senderChargeWei!)} wei) | quota debited none | no sponsor approval observed (no QuotaReserved)`
        : `sender payment not established (${row.senderChargeWei === null ? 'charge not measured' : 'balance equation open'}) | quota debited none | no sponsor approval observed (no QuotaReserved)`;
    case 'RESERVED_WITHOUT_SPONSORED_TX':
      return `paid by the sender ${S} (its own gas) | quota debited ${groupWei(row.reservedWei ?? 0n)} wei | ${row.to !== null && sameAddr(row.to, sponsor) ? 'direct call to the sponsor' : `called ${addrShort(row.to ?? '0x')}, which reached the sponsor (call path not traced)`}, no sponsored tx behind it`;
    default:
      return 'not attributed (UNRESOLVED)';
  }
}

/** The plain-language fee-attribution paragraph for one classified row (every number comes from the row or its block). */
export function explainRow(row: TxRow, block: BlockRecord, sponsorIn: Hex): string[] {
  const sponsor = sponsorIn.toLowerCase() as Hex;
  const out: string[] = [];
  const S = addrShort(row.sender);
  const P = addrShort(sponsor);
  const bd = block.budgetDeltas.find((d) => sameAddr(d.sender, row.sender)) ?? null;
  const budgetRead = bd && bd.beforeWei !== null && bd.afterWei !== null
    ? `The sender's remaining budget at the sponsor read ${groupWei(bd.beforeWei)} wei at block ${row.block - 1} and ${groupWei(bd.afterWei)} wei at block ${row.block}, a drop of ${groupWei(bd.beforeWei - bd.afterWei)} wei${bd.ok ? ', equal to everything this sender reserved in the block' : ` that does NOT match the ${groupWei(bd.reservedWei)} wei reserved in the block (a budget-book finding)`}.`
    : 'The budget could not be read at N-1/N.';
  const vault = block.basis === 'SETTLEMENT_RECONCILED' && block.verdict !== null && block.vaultBefore !== null && block.vaultAfter !== null
    ? `the sponsor's SponsorRegistry balance (lockedBalanceOf) read ${groupWei(block.vaultBefore)} wei at block ${block.block - 1} and ${groupWei(block.vaultAfter)} wei at block ${block.block}, so the block charged ${groupWei(block.chargedWei ?? 0n)} wei against ${groupWei(block.owedWei)} wei owed by its sponsored txs: block verdict ${block.verdict}${block.verdict === 'MATCHED' ? ' (the vault paid exactly what the receipts say it owed, no registry write seen in the block)' : block.verdict === 'NOT_RECONCILABLE' ? ` (another tx in the block may write the vault: ${block.writeCandidates.map((w) => short(w.hash)).join(', ')})` : ''}.`
    : `block ${block.block} basis is ${block.basis}; the vault side could not be reconciled (${block.vaultBefore === null || block.vaultAfter === null ? 'state at N-1 or N was not readable' : 'fee price unavailable'}), so only the receipt-side numbers above are claimed.`;
  const position = `Tx ${short(row.hash)} is a type ${row.type} transaction from ${S}, included in block ${row.block} at index ${row.index} with ${row.status === null ? 'no readable receipt status' : `receipt status ${row.status}${row.status === 1 ? ' (success)' : ' (reverted)'}`}.`;
  out.push(position);
  switch (row.verdict) {
    case 'SPONSORED_OK':
    case 'APPROVED_TARGET_REVERTED': {
      const o = row.feeObligationWei ?? 0n;
      const r = row.reservedWei ?? 0n;
      const cap = row.maxFeePerGas !== null ? row.gasLimit * row.maxFeePerGas : null;
      const x = row.feeObligationWei !== null && o > 0n ? ratio1dp(r, o) : null;
      out.push(`Who paid: the sponsor ${P} is the fee payer (the tx's payer field names it and a QuotaReserved log from it carries this sender and nonce)${row.verdict === 'APPROVED_TARGET_REVERTED' ? `. The target call reverted, but the sponsor had approved the tx, so it still reserved quota${row.feeObligationWei !== null ? ' and the vault still owes the fee' : ''}` : ''}.`
        + (row.senderBalanceDeltaWei !== null && row.senderEquationClosed === true ? ` The sender ${S} paid no fee: its native balance moved ${groupWei(row.senderBalanceDeltaWei)} wei across the block.`
          : row.senderBalanceDeltaWei !== null ? ` The sender's native balance moved ${groupWei(row.senderBalanceDeltaWei)} wei across the block, but its balance equation does not close, so "the sender paid nothing" is not claimed.`
          : ' The sender\'s native balance was not readable, so "the sender paid nothing" is not claimed.'));
      out.push(`Quota debited: ${groupWei(r)} wei, the reservation (QuotaReserved.reservedWei)${cap !== null ? `; gasLimit ${row.gasLimit} x maxFeePerGas ${groupWei(row.maxFeePerGas ?? 0n)} wei = ${groupWei(cap)} wei, ${cap === r ? 'which equals the reservation' : 'which does NOT equal the reservation'}` : ''}. ${budgetRead}`);
      if (row.feeObligationWei === null || row.effectiveGasPriceSource === 'unavailable') out.push(`Fee obligation: not established (effective gas price ${row.effectiveGasPriceSource}), so no settlement amount and no reserved-vs-settled gap is claimed.`);
      else out.push(`Fee obligation: gasUsed ${row.gasUsed} x effectiveGasPrice ${groupWei(row.effectiveGasPrice)} wei (${row.effectiveGasPriceSource}) = ${groupWei(o)} wei, so ${x !== null ? `${x}x` : 'n/a'} as much quota was debited as ${vaultSettled(block) ? 'the vault was charged' : 'the receipt says the vault owes (the vault charge for this block is not reconciled, see Vault)'}. Only the obligation leaves the vault; the quota is debited the reservation (the ${groupWei(r > o ? r - o : 0n)} wei difference is not credited back by block ${row.block}).`);
      out.push(`Vault: ${vault}`);
      break;
    }
    case 'DECLINED_SENDER_PAID':
      if (!declinePaymentProved(row)) {
        out.push(`Who paid: not established. The tx names the sponsor ${P} as payer but no QuotaReserved log from the sponsor exists for it, so no sponsor approval is observed. The tx was included with status 0 and used the sender's nonce, but the sender's balance equation ${row.senderChargeWei === null ? 'could not be read' : 'does not close for the block'}, so no fee amount is attributed to ${S}.`);
        out.push(`Quota debited: none, so the sender's budget at the sponsor is unchanged by this tx. ${budgetRead}`);
        out.push(`Vault: this tx does not touch it and the vault book excludes it. For the block as a whole, ${vault}`);
        break;
      }
      out.push(`Who paid: the sender ${S}. The tx names the sponsor ${P} as payer but no QuotaReserved log from the sponsor exists for it, so no sponsor approval is observed (the node's reason for the failure is not exposed). The tx was included with status 0 and used the sender's nonce.`
        + (row.senderChargeWei !== null ? ` The sender's balance moved ${groupWei(row.senderBalanceDeltaWei ?? 0n)} wei across the block, which the balance equation attributes as ${groupWei(row.senderChargeWei)} wei of fee (${row.feeFormula === 'neither' ? 'gasUsed x price; the equation is open' : `${row.feeFormula} x ${groupWei(row.effectiveGasPrice)} wei`}).` : ' The charge was not measured.'));
      out.push(`Quota debited: none, so the sender's budget at the sponsor is unchanged by this tx. ${budgetRead}`);
      out.push(`Vault: this tx does not touch it and the vault book excludes it. For the block as a whole, ${vault}`);
      break;
    case 'RESERVED_WITHOUT_SPONSORED_TX':
      out.push(`Who paid: the sender ${S} paid the gas of this plain transaction. ${row.to !== null && sameAddr(row.to, sponsor) ? 'It called the sponsor directly' : `It called ${addrShort(row.to ?? '0x')}, not the sponsor; the inner call path is not traced (traces are off)`}, and a QuotaReserved log from the sponsor shows ${groupWei(row.reservedWei ?? 0n)} wei of the sender's budget reserved without any sponsored transaction behind it, so there is no fee obligation and the vault is not charged for it.`
        + (row.senderChargeWei !== null ? ` The sender's own gas charge was measured at ${groupWei(row.senderChargeWei)} wei (${row.feeFormula} x ${groupWei(row.effectiveGasPrice)} wei).` : ''));
      out.push(`Quota debited: ${groupWei(row.reservedWei ?? 0n)} wei. ${budgetRead}`);
      out.push(`Vault: no sponsored tx settles against this reservation in this block. For the block as a whole, ${vault}`);
      break;
    default:
      out.push(`Not attributed: ${row.notes.join('; ') || 'the tx matches no verdict rule'}. The tool prints UNRESOLVED instead of guessing who paid.`);
  }
  return out;
}

/** Two attributed sponsored rows of the same sender and calldata that settled the same fee but reserved different quota. */
export function reservationPair(audits: TxAudit[]): { high: TxRow; low: TxRow } | null {
  const rows = audits.map((a) => a.row).filter((r): r is TxRow => !!r && r.verdict === 'SPONSORED_OK' && r.reservedWei !== null && r.feeObligationWei !== null);
  let best: { high: TxRow; low: TxRow } | null = null;
  for (const a of rows) for (const b of rows) {
    // "same call, same work": same sender, target and calldata, and the same gasUsed at the same price (so the same fee settled)
    if (a === b || !sameAddr(a.sender, b.sender) || a.to === null || b.to === null || !sameAddr(a.to, b.to) || a.input.toLowerCase() !== b.input.toLowerCase()
      || a.gasUsed !== b.gasUsed || a.effectiveGasPrice !== b.effectiveGasPrice || a.feeObligationWei !== b.feeObligationWei) continue;
    if (a.reservedWei! > b.reservedWei! && (!best || a.reservedWei! - b.reservedWei! > best.high.reservedWei! - best.low.reservedWei!)) best = { high: a, low: b };
  }
  return best;
}

export function pairLine(p: { high: TxRow; low: TxRow }): string {
  const x = ratio1dp(p.high.reservedWei!, p.low.reservedWei!);
  return `Same call, same ${groupWei(p.high.feeObligationWei!)} wei settled: ${groupWei(p.high.reservedWei!)} wei of quota debited (tx ${short(p.high.hash)}, gas limit ${p.high.gasLimit} x fee cap ${groupWei(p.high.maxFeePerGas ?? 0n)} wei) versus ${groupWei(p.low.reservedWei!)} wei (tx ${short(p.low.hash)}, ${p.low.gasLimit} x ${groupWei(p.low.maxFeePerGas ?? 0n)} wei)${x ? `: ${x}x less quota for the same work` : ''}.`;
}

export async function runTxAudit(p: { rpc: Rpc; hashes: Hex[]; sponsor?: Hex; registry?: Hex; defaultSponsor?: Hex; concurrency?: number }): Promise<TxAuditResult> {
  const registry = p.registry ?? REGISTRY_DEFAULT;
  const chain = new Chain(p.rpc);
  const misses: string[] = [];
  const audits: TxAudit[] = [];
  const blocksToRead = new Map<string, { sponsor: Hex; block: number }>();
  const staged: { a: TxAudit; block?: number }[] = [];
  for (const hash of p.hashes) {
    const a: TxAudit = { hash, state: 'UNREADABLE', identity: null, sponsor: null, sponsorSource: null, row: null, block: null, txType: null, explorer: `${EXPLORER_TX}${hash}`, paragraph: [], clean: false, reasons: [] };
    audits.push(a);
    let tx: (RpcTx53 & { blockNumber?: string | null; type?: string; from?: string; payer?: string }) | null;
    try {
      tx = await p.rpc.call('eth_getTransactionByHash', [hash]);
    } catch (e) {
      if (e instanceof ReplayMiss) { misses.push(`eth_getTransactionByHash ${hash}`); a.reasons.push('replay cache miss'); continue; }
      if (e instanceof RpcError) { a.reasons.push(`RPC error ${e.code}: ${e.message}`); continue; }
      throw e;
    }
    if (!tx) { a.state = 'NOT_FOUND'; a.reasons.push('the node has no such transaction'); continue; }
    a.txType = tx.type ?? null;
    if (tx.hash && tx.hash.toLowerCase() !== hash.toLowerCase()) a.reasons.push(`the node returned a different hash (${tx.hash})`);
    if (!tx.blockNumber) { a.state = 'PENDING'; a.reasons.push('not included yet (no block number)'); continue; }
    if ((tx.type ?? '').toLowerCase() === '0x53') {
      const id = await verifyRpcIdentity(tx);
      const cv = id.tier === 'VERIFIED' ? id.constraintViolations : [];
      a.identity = id.tier === 'VERIFIED'
        ? { tier: 'VERIFIED', detail: `hash and sender re-derived from the RPC's own fields (sender ${tx.from}, payer ${tx.payer})${cv.length ? `; EIP field constraints violated: ${cv.join('; ')}` : ''}` }
        : { tier: 'UNOBSERVABLE', detail: id.reason ?? 'could not re-derive' };
      // VERIFIED means the hash and sender re-derive; a violated EIP field constraint is reported as its own finding
      if (cv.length) a.reasons.push(`EIP field constraint violated: ${cv.join('; ')}`);
    } else if ((tx.type ?? '').toLowerCase() === '0x2') {
      const r = await identity1559(tx as unknown as Record<string, unknown>);
      a.identity = r.ok ? { tier: 'VERIFIED', detail: `type 0x2: ${r.note} (sender ${tx.from})` } : { tier: 'UNOBSERVABLE', detail: r.note };
    } else a.identity = { tier: 'UNOBSERVABLE', detail: `no re-derivation implemented for tx type ${tx.type}` };
    const flag = p.sponsor;
    const fromPayer = (tx.type ?? '').toLowerCase() === '0x53' && tx.payer && /^0x[0-9a-fA-F]{40}$/.test(tx.payer) && !sameAddr(tx.payer, tx.from ?? '') ? (tx.payer.toLowerCase() as Hex) : null;
    a.sponsor = (flag ?? fromPayer ?? p.defaultSponsor ?? CHALLENGE_SPONSOR).toLowerCase() as Hex;
    a.sponsorSource = flag ? 'flag' : fromPayer ? 'tx payer field' : 'default';
    const n = num(tx.blockNumber);
    blocksToRead.set(`${a.sponsor.toLowerCase()}:${n}`, { sponsor: a.sponsor, block: n });
    staged.push({ a, block: n });
  }
  // one engine pass per (sponsor, block): a block shared by several hashes is read once
  const bySponsor = new Map<string, number[]>();
  for (const { sponsor, block } of blocksToRead.values()) bySponsor.set(sponsor, [...(bySponsor.get(sponsor) ?? []), block]);
  const results = new Map<string, Awaited<ReturnType<typeof runAudit>>>();
  for (const [sponsor, blocks] of bySponsor) {
    const res = await runAudit({ chain, sponsor: sponsor as Hex, registry, blocks, concurrency: p.concurrency ?? 2 });
    results.set(sponsor, res);
    for (const m of res.misses) misses.push(m.what);
  }
  for (const { a, block } of staged) {
    const res = results.get(a.sponsor!.toLowerCase())!;
    const row = res.rows.find((r) => r.hash.toLowerCase() === a.hash.toLowerCase()) ?? null;
    const blk = res.blocks.find((b) => b.block === block) ?? null;
    if (!blk) { a.state = 'UNREADABLE'; a.reasons.push(`block ${block} could not be read completely`); continue; }
    a.block = blk;
    if (!row) {
      a.state = 'OUT_OF_SCOPE';
      a.reasons.push(`not in ${addrShort(a.sponsor!)}'s books: it is not a type-0x53 tx naming that sponsor as payer, it emitted no QuotaReserved from it and it is not a plain call to it`);
      continue;
    }
    a.row = row;
    a.state = 'ATTRIBUTED';
    if (a.identity && a.identity.tier !== 'VERIFIED') a.reasons.push(`identity ${a.identity.tier}: ${a.identity.detail}`);
    a.paragraph = explainRow(row, blk, a.sponsor!);
    if (row.verdict === 'UNRESOLVED') a.reasons.push('UNRESOLVED: who paid could not be established');
    if (row.verdict === 'DECLINED_SENDER_PAID' && !declinePaymentProved(row)) a.reasons.push('declined, but the sender payment is not established (balance equation open or unread)');
    if (blk.verdict === 'NOT_RECONCILABLE') a.reasons.push(`block ${blk.block} is NOT_RECONCILABLE (another tx may write the vault), so the vault side of this answer is not confirmed`);
    else if (blk.basis !== 'SETTLEMENT_RECONCILED' && (row.verdict === 'SPONSORED_OK' || row.verdict === 'APPROVED_TARGET_REVERTED')) a.reasons.push(`block ${blk.block} basis ${blk.basis}: the vault charge was not reconciled`);
    if (blk.verdict === 'UNEXPLAINED') a.reasons.push(`block ${blk.block} is UNEXPLAINED (vault residual ${groupWei(blk.residualWei ?? 0n)} wei, unconfirmed: run scripts/recompute-block.mjs)`);
    const bd = blk.budgetDeltas.find((d) => sameAddr(d.sender, row.sender));
    if (bd && bd.ok === false) a.reasons.push(`budget-book mismatch for the sender in this block${blk.sponsorAdminTx ? ' (the sponsor also received an admin call in this block, which may have changed the budget)' : ''}`);
  }
  for (const a of audits) a.clean = a.state === 'ATTRIBUTED' && a.reasons.length === 0;
  misses.sort();
  return { audits, misses: [...new Set(misses)] };
}

export function renderTxAudit(a: TxAudit): string[] {
  const o: string[] = [];
  o.push(`tx ${a.hash}`);
  o.push(`  explorer   ${a.explorer}`);
  if (a.identity) o.push(...wrap(`identity   ${a.identity.tier}  ${a.identity.detail}`, 2).map((l, i) => (i === 0 ? l : `  ${' '.repeat(11)}${l.trimStart()}`)));
  if (a.row && a.block) {
    o.push(`  position   block ${a.row.block} index ${a.row.index}  type ${a.row.type}  status ${a.row.status}  sponsor ${addrShort(a.sponsor!)} (${a.sponsorSource})`);
    o.push(`  verdict    ${a.row.verdict}  tier ${a.row.tier}  |  block ${a.block.block}: ${a.block.verdict ?? a.block.basis}`);
    o.push(...wrap(`answer     ${answerLine(a.row, a.sponsor!, a.block)}`, 2).map((l, i) => (i === 0 ? l : `  ${' '.repeat(11)}${l.trimStart()}`)));
    // the engine's own caveats (open equation, computed price, misparse) are printed, never kept only in JSONL
    if (a.row.notes.length) o.push(...wrap(`notes      ${a.row.notes.join('; ')}`, 2).map((l, i) => (i === 0 ? l : `  ${' '.repeat(11)}${l.trimStart()}`)));
    o.push('');
    for (const line of a.paragraph) o.push(...wrap(line, 2));
  } else {
    o.push(`  state      ${a.state}`);
  }
  for (const r of a.reasons) o.push(`  finding    ${r}`);
  o.push('');
  return o;
}

export function txJsonl(a: TxAudit): string {
  const r = a.row;
  return JSON.stringify({
    kind: 'txaudit', hash: a.hash, state: a.state, identity: a.identity, sponsor: a.sponsor, sponsorSource: a.sponsorSource, txType: a.txType,
    block: r?.block ?? null, index: r?.index ?? null, status: r?.status ?? null, verdict: r?.verdict ?? null, tier: r?.tier ?? null,
    sender: r?.sender ?? null, payer: r?.payer ?? null,
    // provenance: a machine reader can tell a measured charge from an assumed one
    feeFormula: r?.feeFormula ?? null, effectiveGasPriceSource: r?.effectiveGasPriceSource ?? null, paymentProved: r ? (r.verdict === 'DECLINED_SENDER_PAID' ? declinePaymentProved(r) : null) : null, notes: r?.notes ?? [],
    gasLimit: r ? r.gasLimit.toString() : null, maxFeePerGas: r?.maxFeePerGas?.toString() ?? null, gasUsed: r ? r.gasUsed.toString() : null, effectiveGasPrice: r ? r.effectiveGasPrice.toString() : null,
    feeObligationWei: r?.feeObligationWei?.toString() ?? null, reservedWei: r?.reservedWei?.toString() ?? null, senderChargeWei: r?.senderChargeWei?.toString() ?? null, senderBalanceDeltaWei: r?.senderBalanceDeltaWei?.toString() ?? null,
    blockVerdict: a.block?.verdict ?? null, blockBasis: a.block?.basis ?? null, chargedWei: a.block?.chargedWei?.toString() ?? null, owedWei: a.block?.owedWei?.toString() ?? null,
    explorer: a.explorer, paragraph: a.paragraph, findings: a.reasons, clean: a.clean,
  });
}
