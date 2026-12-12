/**
 * Rendering: ledger rows, block lines, the footer (ui.md "Components") and the JSONL records (architecture.md).
 * The CANONICAL output is rows + block lines + footer + JSONL; provenance (rpc host, request counts, head, clock)
 * lives only in `header()`, which the CLI sends to stderr so stdout is byte-identical between a live run and `--replay`.
 */
import type { BlockRecord, Hex, TxRow } from './types.js';
import type { Summary } from './reconcile.js';
import { addrShort, groupWei, jsonReplacer, short } from './util.js';

export interface Style { color: boolean }
const C = { green: '\x1b[32m', yellow: '\x1b[33m', dim: '\x1b[2m', red: '\x1b[31m', off: '\x1b[0m' };
const paint = (st: Style, c: keyof typeof C, s: string): string => (st.color ? `${C[c]}${s}${C.off}` : s);

const VERDICT_COLOR: Record<string, keyof typeof C> = {
  SPONSORED_OK: 'green', MATCHED: 'green', PARTIAL_DEBIT: 'green',
  APPROVED_TARGET_REVERTED: 'green', DECLINED_SENDER_PAID: 'yellow', RESERVED_WITHOUT_SPONSORED_TX: 'yellow',
  UNRESOLVED: 'yellow', NOT_RECONCILABLE: 'yellow', UNEXPLAINED: 'yellow',
};
const pad = (s: string, n: number): string => s.padEnd(n);
const rpad = (s: string, n: number): string => s.padStart(n);

export function header(p: { sponsor: Hex; from: number | null; to: number | null; basis: string; rpcHost: string; live: number; hits: number; replay: boolean }): string {
  const prov = p.replay ? `REPLAY ${p.hits} cache hits` : `LIVE ${p.live} requests (${p.hits} cache hits)`;
  return `settleprove audit  sponsor ${addrShort(p.sponsor)}  blocks ${p.from} -> ${p.to}  basis ${p.basis}  rpc ${p.rpcHost}  ${prov}`;
}

export interface Layout { block: number; verdict: number; obligation: number; reserved: number }
const WIDTH = 100;

/** Column widths from the rows actually printed (deterministic for a given row set, so replay output is identical). */
export function layout(rows: TxRow[]): Layout {
  const w = { block: 'block'.length, verdict: 'verdict'.length, obligation: 'fee obligation (wei)'.length, reserved: 'reserved (wei)'.length };
  for (const r of rows) {
    w.block = Math.max(w.block, String(r.block).length);
    w.verdict = Math.max(w.verdict, r.verdict.length);
    w.obligation = Math.max(w.obligation, r.feeObligationWei !== null ? groupWei(r.feeObligationWei).length : 1);
    w.reserved = Math.max(w.reserved, r.reservedWei !== null ? groupWei(r.reservedWei).length : 1);
  }
  return w;
}

export function ledgerHeader(st: Style, l: Layout): string {
  return paint(st, 'dim', [pad('block', l.block), pad('tx', 10), pad('verdict', l.verdict), rpad('fee obligation (wei)', l.obligation), rpad('reserved (wei)', l.reserved), 'tier'].join(' '));
}

function wrap(text: string, indent: number): string[] {
  const out: string[] = [];
  let cur = '';
  for (const word of text.split(' ')) {
    if (cur && indent + cur.length + 1 + word.length > WIDTH) { out.push(cur); cur = word; }
    else cur = cur ? `${cur} ${word}` : word;
  }
  if (cur) out.push(cur);
  return out.map((l) => ' '.repeat(indent) + l);
}

export function rowLine(r: TxRow, st: Style, l: Layout): string {
  const obl = r.feeObligationWei !== null ? groupWei(r.feeObligationWei) : '-';
  const res = r.reservedWei !== null ? groupWei(r.reservedWei) : '-';
  const line = [pad(String(r.block), l.block), pad(short(r.hash), 10), paint(st, VERDICT_COLOR[r.verdict] ?? 'dim', pad(r.verdict, l.verdict)), rpad(obl, l.obligation), rpad(res, l.reserved), paint(st, 'dim', r.tier)].join(' ');
  const note = rowNote(r);
  return note ? `${line}\n${paint(st, 'dim', wrap(note, 4).join('\n'))}` : line;
}

function rowNote(r: TxRow): string | null {
  const who = short(r.sender, 6);
  switch (r.verdict) {
    case 'SPONSORED_OK':
      return null;
    case 'APPROVED_TARGET_REVERTED':
      return `${who}: the call reverted (receipt status 0) but the sponsor had approved it: ${groupWei(r.reservedWei ?? 0n)} wei reserved, vault still owes ${groupWei(r.feeObligationWei ?? 0n)} wei`;
    case 'DECLINED_SENDER_PAID': {
      const how = r.senderChargeWei !== null
        ? `${who} paid ${groupWei(r.senderChargeWei)} wei (${r.feeFormula === 'neither' ? 'gasUsed x price, equation open' : `${r.feeFormula} x ${groupWei(r.effectiveGasPrice)} wei`})`
        : `${who} was the fee payer (charge not measured)`;
      return `${how}: included with status 0, no QuotaReserved from the sponsor; the vault book excludes it`;
    }
    case 'RESERVED_WITHOUT_SPONSORED_TX':
      return `${who}: direct willPay call reserved ${groupWei(r.reservedWei ?? 0n)} wei of budget; no sponsored tx, so nothing settles from the vault`;
    default:
      return `${who}: ${r.notes.join('; ') || 'could not be classified'}`;
  }
}

export function blockLine(b: BlockRecord, st: Style): string {
  const v = b.verdict;
  let text: string;
  if (b.basis !== 'SETTLEMENT_RECONCILED' || v === null) {
    text = `block ${b.block}  vault ${b.basis === 'UNOBSERVABLE' ? 'fee price unavailable' : 'state unreadable'}  owed ${groupWei(b.owedWei)}  ${b.basis}`;
    return paint(st, 'yellow', text);
  }
  const charged = groupWei(b.chargedWei ?? 0n);
  const tail = v === 'NOT_RECONCILABLE'
    ? `NOT_RECONCILABLE residual ${groupWei(b.residualWei ?? 0n)} write ${b.writeCandidates.map((w) => `${short(w.hash)} ${w.selector ?? 'no-selector'}`).join(',')}`
    : v === 'UNEXPLAINED'
      ? `UNEXPLAINED residual ${groupWei(b.residualWei ?? 0n)} (unconfirmed)`
      : v;
  const zero = b.owedZero ? '  (owed = 0)' : '';
  return `block ${b.block}  vault charged ${charged}  owed ${groupWei(b.owedWei)}  ${paint(st, VERDICT_COLOR[v] ?? 'dim', tail)}${zero}`;
}

export function budgetLines(b: BlockRecord, st: Style): string[] {
  return b.budgetDeltas
    .filter((d) => d.ok === false || d.ok === null)
    .map((d) => paint(st, 'yellow', `  budget ${short(d.sender, 6)}  ${d.ok === null ? 'unreadable' : `before ${groupWei(d.beforeWei!)} after ${groupWei(d.afterWei!)} reserved ${groupWei(d.reservedWei)} MISMATCH${b.sponsorAdminTx ? ' (same-block sponsor admin call)' : ''}`}`));
}

export function footer(s: Summary, st: Style): string[] {
  const unexplainedText = s.cleanStatement
    ? '0 wei unexplained'
    : s.unexplained > 0
      ? `${groupWei(s.unexplainedResidualWei)} wei unexplained (unconfirmed)`
      : `unexplained: not claimed (${s.cleanBlockers.join('; ')})`;
  const vault = `vault book    ${s.matched}/${s.sponsoredBlocks} blocks with sponsored fees MATCHED (+${s.partialDebit} PARTIAL_DEBIT: charged < owed by the EIP short-vault rule)  charged ${groupWei(s.sumChargedWei)} vs owed ${groupWei(s.sumOwedWei)} wei  ${unexplainedText}  |  ${s.notReconcilable} NOT_RECONCILABLE (same-block vault write)  |  ${s.owedZeroBlocks} owed = 0 blocks (no sponsored fee: direct willPay and/or declines)`;
  const ratio = s.ratioSponsored === null ? 'n/a' : `${s.ratioSponsored}x`;
  const budget = `budget book   reserved by sponsored txs ${groupWei(s.sumReservedSponsoredWei)}  vs  their fee obligations ${groupWei(s.sumFeeObligationWei)} wei  ->  ${paint(st, 'yellow', ratio)}  |  direct willPay reservations ${s.directReservations} (${groupWei(s.directReservedWei)} wei, settle nothing)`;
  const o = s.outcomes;
  const outcomes = `outcomes      ${o.SPONSORED_OK} SPONSORED_OK  ${o.APPROVED_TARGET_REVERTED} APPROVED_TARGET_REVERTED  ${o.DECLINED_SENDER_PAID.verified + o.DECLINED_SENDER_PAID.inferred} DECLINED_SENDER_PAID (${o.DECLINED_SENDER_PAID.verified} VERIFIED / ${o.DECLINED_SENDER_PAID.inferred} INFERRED)  ${o.RESERVED_WITHOUT_SPONSORED_TX} RESERVED_WITHOUT_SPONSORED_TX   [expected: brief/kit-documented]  ${o.UNRESOLVED} UNRESOLVED`;
  const d = s.discrepancies;
  const disc = `discrepancies ${d.unexplainedBlocks} UNEXPLAINED blocks${d.unexplainedBlocks ? ' (unconfirmed: run scripts/recompute-block.mjs)' : ''}  ${d.budgetRows} budget-book rows  ${d.docVsChainRows} doc-vs-chain rows (EIP text vs node behaviour)`;
  const scope = s.scopeSender ? ` scope: only blocks where ${short(s.scopeSender, 6)} reserved quota were read, so the books above cover those blocks only;` : '';
  const cov = `coverage      ${s.blocksScanned} blocks scanned, ${s.activityBlocks} with sponsor activity;${scope} declines outside activity blocks not scanned (name their blocks with --blocks N,M); tiers: ${s.tiers.VERIFIED} VERIFIED ${s.tiers.INFERRED} INFERRED ${s.tiers.UNOBSERVABLE} UNOBSERVABLE`;
  const t = s.topRatioRow;
  const next = t && t.to
    ? `next          node dist/cli.js size --sponsor ${s.sponsor} --sender ${t.sender} --target ${t.to} --data ${t.input}   (row ${short(t.hash)}: reserved ${groupWei(t.reservedWei)} wei vs obligation ${groupWei(t.feeObligationWei)} wei)`
    : 'next          no approved sponsored tx in range, nothing to size';
  return [vault, budget, outcomes, disc, cov, next];
}

export function jsonl(rows: TxRow[], blocks: BlockRecord[], s: Summary): string[] {
  const out: string[] = [];
  const merged = [...rows.map((r) => ({ k: r.block, o: 0, v: r })), ...blocks.map((b) => ({ k: b.block, o: 1, v: b }))];
  merged.sort((a, b) => a.k - b.k || a.o - b.o);
  for (const m of merged) out.push(JSON.stringify(m.v, jsonReplacer));
  out.push(JSON.stringify(s, jsonReplacer));
  return out;
}
