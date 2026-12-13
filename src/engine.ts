/**
 * Audit engine: discover activity blocks from QuotaReserved logs, fetch each block + receipts + pinned state reads,
 * classify, reconcile. Output ordering is by (block, tx index) so it never depends on request completion order.
 */
import { Chain, REGISTRY_DEFAULT } from './chain.js';
import { classifyTx, findWriteCandidates, quotaEvents, selectorOf, unresolvedNoReceipt, type ClassifyCtx } from './classify.js';
import { applyEquation, budgetDelta, reconcileBlock, solveSenderEquation, summarize, type Summary } from './reconcile.js';
import { ReplayMiss } from './rpc.js';
import type { BlockRecord, Hex, QuotaReservedEvent, RpcBlock, RpcReceipt, TxRow } from './types.js';
import { big, num, sameAddr } from './util.js';

export interface AuditOptions {
  chain: Chain;
  sponsor: Hex;
  registry?: Hex;
  from?: number;
  to?: number;
  /** explicit block list (fixtures, `--tx`): skips discovery */
  blocks?: number[];
  /** audit only this sender's QuotaReserved (filters discovery by the indexed sender topic) */
  sender?: Hex;
  concurrency?: number;
  onProgress?: (done: number, total: number) => void;
}

export interface AuditResult {
  rows: TxRow[];
  blocks: BlockRecord[];
  summary: Summary;
  /** replay/fetch problems: the audit is incomplete when non-empty */
  misses: { what: string }[];
  failedWindows: { from: number; to: number }[];
  windows: number;
}

async function pool<T, R>(items: T[], n: number, fn: (x: T, i: number) => Promise<R>, tick?: () => void): Promise<R[]> {
  const out = new Array<R>(items.length);
  let next = 0;
  let failed = false; // after the first throw, the other workers stop taking items (no further RPC load)
  const worker = async (): Promise<void> => {
    for (;;) {
      if (failed) return;
      const i = next++;
      if (i >= items.length) return;
      try { out[i] = await fn(items[i]!, i); } catch (e) { failed = true; throw e; }
      tick?.();
    }
  };
  await Promise.all(Array.from({ length: Math.max(1, Math.min(n, items.length)) }, worker));
  return out;
}

interface BlockFetch {
  block: RpcBlock;
  receipts: Map<string, RpcReceipt>;
  vaultBefore: bigint | null;
  vaultAfter: bigint | null;
  budgets: Map<string, [bigint | null, bigint | null]>;
  balances: Map<string, [bigint | null, bigint | null]>;
}

export async function runAudit(o: AuditOptions): Promise<AuditResult> {
  const registry = o.registry ?? REGISTRY_DEFAULT;
  const misses: AuditResult['misses'] = [];
  let failedWindows: { from: number; to: number }[] = [];
  let windows = 0;
  let activity: number[];
  if (o.blocks) {
    activity = [...new Set(o.blocks)].sort((a, b) => a - b);
  } else {
    if (o.from === undefined || o.to === undefined) throw new Error('audit needs --from-block and --to-block (or --tx)');
    const senderTopic = o.sender ? (`0x${o.sender.slice(2).toLowerCase().padStart(64, '0')}` as Hex) : undefined;
    const d = await o.chain.quotaLogs(o.sponsor, o.from, o.to, senderTopic);
    windows = d.windows;
    failedWindows = d.failedWindows;
    activity = [...new Set(d.logs.map((l) => num(l.blockNumber)))].sort((a, b) => a - b);
    for (const w of failedWindows) misses.push({ what: `eth_getLogs ${w.from}..${w.to}` });
  }

  let done = 0;
  const fetched = await pool(activity, o.concurrency ?? 4, async (n): Promise<BlockFetch | null> => {
    try {
      const block = await o.chain.block(n);
      if (!block) {
        misses.push({ what: `block ${n}: not found (pruned or not yet available)` });
        return null;
      }
      const receipts = await o.chain.receipts(block);
      const [vaultBefore, vaultAfter] = await Promise.all([
        o.chain.lockedBalance(registry, o.sponsor, n - 1),
        o.chain.lockedBalance(registry, o.sponsor, n),
      ]);
      // senders whose budget and balance we read: every QuotaReserved sender + every sender of a tx naming the sponsor
      const senders = new Set<string>();
      for (const t of block.transactions) {
        const r = receipts.get(t.hash.toLowerCase());
        if (!r) continue;
        for (const e of quotaEvents(r.logs, o.sponsor)) senders.add(e.sender.toLowerCase());
        if (t.type.toLowerCase() === '0x53' && sameAddr(t.payer, o.sponsor)) senders.add(t.from.toLowerCase());
      }
      const budgets = new Map<string, [bigint | null, bigint | null]>();
      const balances = new Map<string, [bigint | null, bigint | null]>();
      for (const s of senders) {
        budgets.set(s, [await o.chain.remainingBudget(o.sponsor, s as Hex, n - 1), await o.chain.remainingBudget(o.sponsor, s as Hex, n)]);
        balances.set(s, [await o.chain.balance(s as Hex, n - 1), await o.chain.balance(s as Hex, n)]);
      }
      return { block, receipts, vaultBefore, vaultAfter, budgets, balances };
    } catch (e) {
      if (e instanceof ReplayMiss) {
        misses.push({ what: `block ${n}: ${e.misses.map((m) => `${m.method} ${JSON.stringify(m.params)}`).join('; ')}` });
        return null;
      }
      throw e;
    }
  }, () => o.onProgress?.(++done, activity.length));

  const rows: TxRow[] = [];
  const blocks: BlockRecord[] = [];
  for (const f of fetched) {
    if (!f) continue;
    const n = num(f.block.number);
    const ctx: ClassifyCtx = { sponsor: o.sponsor, registry, baseFeePerGas: f.block.baseFeePerGas ? big(f.block.baseFeePerGas) : null };
    const blockRows: TxRow[] = [];
    let incomplete = false;
    for (const t of f.block.transactions) {
      const r = f.receipts.get(t.hash.toLowerCase());
      if (!r) {
        incomplete = true;
        if (sameAddr(t.payer, o.sponsor)) blockRows.push(unresolvedNoReceipt(t, n));
        continue;
      }
      const row = classifyTx(t, r, n, ctx);
      if (row) blockRows.push(row);
    }
    const byHash = new Map(blockRows.map((r) => [r.hash.toLowerCase(), r]));
    // sender balance equation per sender, then apply to that sender's rows
    const bySender = new Map<string, TxRow[]>();
    for (const r of blockRows) bySender.set(r.sender, [...(bySender.get(r.sender) ?? []), r]);
    for (const [s, rs] of bySender) {
      const bal = f.balances.get(s);
      const eq = bal && bal[0] !== null && bal[1] !== null
        ? solveSenderEquation(s, f.block.transactions, f.receipts, byHash, o.sponsor, bal[0], bal[1])
        : null;
      applyEquation(rs, eq);
    }
    // budget book: QuotaReserved events per sender in this block (+ decline senders, expected unchanged)
    const evBySender = new Map<string, QuotaReservedEvent[]>();
    for (const t of f.block.transactions) {
      const r = f.receipts.get(t.hash.toLowerCase());
      if (r) for (const e of quotaEvents(r.logs, o.sponsor)) evBySender.set(e.sender.toLowerCase(), [...(evBySender.get(e.sender.toLowerCase()) ?? []), e]);
    }
    const budgetDeltas = [...f.budgets.entries()]
      .sort(([a], [b]) => (a < b ? -1 : 1))
      .map(([s, [b0, b1]]) => budgetDelta(s as Hex, b0, b1, evBySender.get(s) ?? []));
    const writeCandidates = findWriteCandidates(f.block, f.receipts, ctx);
    const rowHashes = new Set(blockRows.map((r) => r.hash.toLowerCase()));
    const otherTxs = f.block.transactions
      .filter((t) => !rowHashes.has(t.hash.toLowerCase()))
      .map((t) => ({ hash: t.hash, to: t.to ? (t.to.toLowerCase() as Hex) : null, selector: selectorOf(t.input) }));
    const sponsorAdminTx = writeCandidates.some((w) => w.reason === 'sponsor-call');
    blocks.push(reconcileBlock({ block: n, rows: blockRows, vaultBefore: f.vaultBefore, vaultAfter: f.vaultAfter, writeCandidates, budgetDeltas, otherTxs, sponsorAdminTx, incomplete }));
    rows.push(...blockRows);
  }
  rows.sort((a, b) => a.block - b.block || a.index - b.index);
  blocks.sort((a, b) => a.block - b.block);
  const from = o.from ?? (activity.length ? activity[0]! : null);
  const to = o.to ?? (activity.length ? activity.at(-1)! : null);
  const blocksScanned = o.blocks ? activity.length : (o.to! - o.from! + 1);
  const summary = summarize({ sponsor: o.sponsor, from, to, blocksScanned, rows, blocks, scopeSender: o.sender ?? null });
  misses.sort((a, b) => (a.what < b.what ? -1 : 1));
  return { rows: o.sender ? rows.filter((r) => sameAddr(r.sender, o.sender!)) : rows, blocks, summary, misses, failedWindows, windows };
}

