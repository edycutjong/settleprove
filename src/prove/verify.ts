/**
 * `prove --verify <evidence-dir>`: the brief's boundary-verification script. Keyless and read-only. Re-reads every
 * boundary tx recorded in `send-ledger.json` from the RPC (LIVE) or from a cache (`--replay`), re-derives the hash and
 * sender from the RPC's own fields, classifies the tx and its block with the same engine as `audit`, and checks the
 * result against the expectations frozen in `plan.json` (its sha256 is in the ledger).
 */
import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { basename, join, resolve } from 'node:path';
import { recoverTransactionAddress, keccak256 } from 'viem';
import { Chain, REGISTRY_DEFAULT } from '../chain.js';
import { runAudit } from '../engine.js';
import { verifyRpcIdentity, type RpcTx53 } from '../codec53.js';
import { ReplayMiss, hexQty, type Rpc } from '../rpc.js';
import type { Hex } from '../types.js';
import { groupWei, sameAddr } from '../util.js';
import { SYSTEMIC_ERROR, type Ledger } from './send.js';

export interface VerifyRow {
  id: string;
  hash: Hex | null;
  expected: string;
  observed: string;
  ok: boolean;
  identity: string;
  explorer: string | null;
  notes: string[];
}

export interface VerifyResult {
  rows: VerifyRow[];
  blockVerdicts: { block: number; verdict: string; basis: string }[];
  gates: { name: string; ok: boolean; detail: string }[];
  planShaOk: boolean;
  ok: boolean;
  misses: string[];
}

interface FrozenRow { id: string; account: 'A' | 'B'; sender: Hex; expect: string; kind: '0x53' | '0x2' }

const EXPLORER = 'https://atlantic.pharosscan.xyz/tx/';

/** Re-derive hash and sender of a type-0x2 tx from the RPC's own fields (the T6 path). */
export async function identity1559(j: Record<string, unknown>): Promise<{ ok: boolean; note: string }> {
  try {
    const fields = j as { hash: Hex; from: string; type: string; chainId: string; nonce: string; maxFeePerGas: string; maxPriorityFeePerGas: string; gas: string; to: Hex; value: string; input: Hex; v: string; r: Hex; s: Hex; yParity?: string; accessList?: { address: Hex; storageKeys: Hex[] }[] };
    const { serializeTransaction } = await import('viem');
    const yParity = fields.yParity !== undefined ? Number(BigInt(fields.yParity)) : Number(BigInt(fields.v));
    const serialized = serializeTransaction({
      type: 'eip1559', chainId: Number(BigInt(fields.chainId)), nonce: Number(BigInt(fields.nonce)), maxFeePerGas: BigInt(fields.maxFeePerGas), maxPriorityFeePerGas: BigInt(fields.maxPriorityFeePerGas),
      gas: BigInt(fields.gas), to: fields.to, value: BigInt(fields.value), data: fields.input, accessList: (fields.accessList ?? []).map((a) => ({ address: a.address, storageKeys: a.storageKeys ?? [] })),
    }, { r: fields.r, s: fields.s, yParity: yParity as 0 | 1 });
    const hash = keccak256(serialized);
    const sender = await recoverTransactionAddress({ serializedTransaction: serialized as never });
    const ok = hash.toLowerCase() === fields.hash.toLowerCase() && sender.toLowerCase() === fields.from.toLowerCase();
    return { ok, note: ok ? 'hash and sender re-derived from the RPC fields' : `re-derivation differs (hash ${hash}, sender ${sender})` };
  } catch (e) {
    return { ok: false, note: `could not re-derive: ${(e as Error).message}` };
  }
}

export function resolveLedgerPath(dir: string): string {
  const own = join(dir, 'send-ledger.json');
  if (existsSync(own)) return own;
  // a raw `runs/<ts>` directory: the ledger sits one level up and must name this directory
  const up = join(dir, '..', 'send-ledger.json');
  if (existsSync(up) && basename((JSON.parse(readFileSync(up, 'utf8')) as Ledger).runDir) === basename(resolve(dir))) return up;
  return own;
}

export async function runVerify(dir: string, rpc: Rpc, sponsorOverride?: Hex): Promise<VerifyResult> {
  const ledgerPath = resolveLedgerPath(dir);
  const planPath = join(dir, 'plan.json');
  if (!existsSync(ledgerPath) || !existsSync(planPath)) throw new Error(`${dir} has no send-ledger.json / plan.json (expected the promoted run evidence)`);
  const ledger = JSON.parse(readFileSync(ledgerPath, 'utf8')) as Ledger;
  const planRaw = readFileSync(planPath);
  const planShaOk = createHash('sha256').update(planRaw).digest('hex') === ledger.planSha256;
  const plan = JSON.parse(planRaw.toString('utf8')) as { rows: FrozenRow[] };
  const frozen = new Map(plan.rows.map((r) => [r.id, r]));
  const sponsor = sponsorOverride ?? ledger.sponsor;
  const misses: string[] = [];

  const sent = ledger.sends.filter((s) => s.hash && (s.state === 'included' || s.state === 'not_included' || s.state === 'rejected'));
  // a planned row the run skipped is still a row: it passes only if the frozen plan expected it could be skipped
  const skipped = ledger.sends.filter((s) => s.state === 'skipped');
  const included = sent.filter((s) => s.state === 'included' && s.blockNumber !== undefined);
  const blocks = [...new Set(included.map((s) => s.blockNumber!))].sort((a, b) => a - b);
  const audit = blocks.length ? await runAudit({ chain: new Chain(rpc), sponsor, registry: REGISTRY_DEFAULT, blocks, concurrency: 2 }) : null;
  for (const m of audit?.misses ?? []) misses.push(m.what);
  const rowByHash = new Map((audit?.rows ?? []).map((r) => [r.hash.toLowerCase(), r]));

  const rows: VerifyRow[] = [];
  for (const s of sent) {
    const base = s.id.replace("'", '');
    const f = frozen.get(base);
    const expected = f?.expect ?? '(not in the frozen plan)';
    const notes: string[] = [];
    let observed = s.state === 'rejected' ? 'REJECTED_BEFORE_INCLUSION' : s.state === 'not_included' ? 'NOT_INCLUDED' : 'UNKNOWN';
    let identity = 'n/a';
    let ok = false;
    if (s.state === 'included') {
      try {
        const tx = await rpc.call<(RpcTx53 & { type: string; from: string }) | null>('eth_getTransactionByHash', [s.hash]);
        if (!tx) { notes.push('tx not found on this node'); }
        else {
          if (tx.type?.toLowerCase() === '0x53') {
            const id = await verifyRpcIdentity(tx);
            identity = id.tier === 'VERIFIED' ? 'VERIFIED' : `UNOBSERVABLE (${id.reason ?? 'unknown'})`;
            if (id.tier === 'VERIFIED' && id.constraintViolations.length) notes.push(`EIP field constraint violated: ${id.constraintViolations.join('; ')}`);
          } else {
            const r = await identity1559(tx as unknown as Record<string, unknown>);
            identity = r.ok ? 'VERIFIED' : `UNOBSERVABLE (${r.note})`;
          }
          if (f && !sameAddr(tx.from, f.sender)) notes.push(`sender ${tx.from} differs from the frozen plan's ${f.sender}`);
          // the control row must be Account B's, by the frozen plan AND by the chain (the gate below is named after it)
          if (base === 'T0' && f && f.account !== 'B') notes.push(`the frozen plan marks ${s.id} as account ${f.account}, not B`);
          if (base === 'T0' && !sameAddr(tx.from, ledger.accounts.B)) notes.push(`sender ${tx.from} is not Account B ${ledger.accounts.B}`);
          if (tx.hash?.toLowerCase() !== s.hash!.toLowerCase()) notes.push('RPC hash differs from the ledger hash');
        }
        const row = rowByHash.get(s.hash!.toLowerCase());
        if (row) observed = row.verdict; else notes.push('tx not classified by the engine (block unreadable or no sponsor involvement)');
        const allowed = expected.split('|').map((x) => x.trim());
        if (row && row.tier !== 'VERIFIED') notes.push(`row tier ${row.tier}, not VERIFIED`);
        ok = row !== undefined && allowed.includes(observed) && identity.startsWith('VERIFIED') && notes.length === 0;
        if (row) notes.push(`fee obligation ${row.feeObligationWei !== null ? groupWei(row.feeObligationWei) : 'n/a'} wei, reserved ${row.reservedWei !== null ? groupWei(row.reservedWei) : 'n/a'} wei, tier ${row.tier}`);
      } catch (e) {
        if (e instanceof ReplayMiss) misses.push(`eth_getTransactionByHash ${s.hash}`);
        notes.push(`read failed: ${(e as Error).message}`);
      }
    } else if (s.state === 'not_included') {
      try {
        const tx = await rpc.call<unknown>('eth_getTransactionByHash', [s.hash], { unpinned: true });
        notes.push(tx ? 'the node now has this tx (it may have been included after the run: re-record)' : 'the node answered null: it has no such tx');
        ok = expected.includes('NOT_INCLUDED') && !tx;
      } catch (e) { notes.push(`not provable: the node did not answer (${(e as Error).message}); a failed read is never read as absence`); }
    } else {
      notes.push(`RPC error recorded verbatim in the run: ${s.error ?? 'n/a'}`);
      const systemic = SYSTEMIC_ERROR.test(s.error ?? '');
      if (systemic) notes.push('the recorded error is a systemic sponsor error (BLOCKED), not a boundary observation');
      ok = expected.includes('REJECTED_BEFORE_INCLUSION') && !systemic;
    }
    rows.push({ id: s.id, hash: s.hash, expected, observed, ok, identity, explorer: s.hash ? `${EXPLORER}${s.hash}` : null, notes });
  }
  for (const s of skipped) {
    const f = frozen.get(s.id.replace("'", ''));
    const expected = f?.expect ?? '(not in the frozen plan)';
    rows.push({ id: s.id, hash: null, expected, observed: 'SKIPPED', ok: expected.split('|').map((x) => x.trim()).includes('SKIPPED'), identity: 'n/a', explorer: null, notes: [`skipped by the run: ${(s as { reason?: string }).reason ?? 'no reason recorded'}`] });
  }
  const bv = (audit?.blocks ?? []).map((b) => ({ block: b.block, verdict: b.verdict ?? 'n/a', basis: b.basis, budgetOk: b.budgetDeltas.every((d) => d.ok === true) }));
  // completeness: every frozen plan row has exactly one terminal ledger entry (a truncated ledger must not pass)
  const TERMINAL = new Set(['included', 'not_included', 'rejected', 'skipped']);
  const ledgerIds = ledger.sends.map((x) => x.id.replace("'", ''));
  const coverage: string[] = [];
  for (const r of plan.rows) if (!ledgerIds.includes(r.id)) coverage.push(`${r.id} missing from the ledger`);
  for (const x of ledger.sends) if (!TERMINAL.has(x.state)) coverage.push(`${x.id} state ${x.state} is not terminal`);
  const dup = ledger.sends.map((x) => x.id).filter((id, i, a) => a.indexOf(id) !== i);
  if (dup.length) coverage.push(`duplicate ledger ids ${[...new Set(dup)].join(', ')}`);

  const by = (id: string): VerifyRow | undefined => rows.find((r) => r.id === id) ?? rows.find((r) => r.id === `${id}'`);
  const t0 = rows.find((r) => (r.id === 'T0' || r.id === "T0'") && r.observed === 'SPONSORED_OK' && r.ok);
  const t1 = by('T1');
  const t6 = by('T6');
  const t2 = by('T2');
  const t5 = by('T5');
  const boundary = [t1, t6, t2, t5].filter((r): r is VerifyRow => !!r && r.ok);
  const includedBoundary = boundary.filter((r) => r.observed !== 'NOT_INCLUDED' && r.observed !== 'REJECTED_BEFORE_INCLUSION');
  // the plan was frozen (local clock) before the first own tx was included (chain clock): a hostile reviewer cannot be told
  // the plan was written afterwards unless the two clocks disagree by more than the gap shown here
  let freezeOk = false;
  let freezeDetail = 'no included tx';
  const frozenAt = (JSON.parse(planRaw.toString('utf8')) as { frozenAt?: string }).frozenAt;
  if (blocks.length && frozenAt) {
    try {
      const b = await rpc.call<{ timestamp?: string } | null>('eth_getBlockByNumber', [hexQty(blocks[0]!), true]);
      if (b?.timestamp) {
        const chainSec = Number(BigInt(b.timestamp));
        const frozenSec = Date.parse(frozenAt) / 1000;
        freezeOk = frozenSec < chainSec;
        freezeDetail = `plan frozen ${frozenAt} (local clock) ${freezeOk ? 'before' : 'NOT before'} block ${blocks[0]} at ${new Date(chainSec * 1000).toISOString()} (chain clock)`;
      } else freezeDetail = `block ${blocks[0]} has no timestamp`;
    } catch (e) {
      if (e instanceof ReplayMiss) misses.push(`eth_getBlockByNumber ${hexQty(blocks[0]!)}`);
      freezeDetail = `block ${blocks[0]} could not be read`;
    }
  }
  const gates = [
    { name: 'frozen plan.json matches the ledger sha256', ok: planShaOk, detail: ledger.planSha256 },
    { name: 'the plan\'s recorded freeze time precedes the first own tx (a consistency check of two clocks, not independent proof)', ok: freezeOk, detail: freezeDetail },
    { name: 'the run was not stopped by a systemic sponsor error', ok: !ledger.blocked, detail: ledger.blocked ?? 'not blocked' },
    { name: 'Account B control tx: sponsored, included, status 1', ok: !!t0, detail: t0 ? `${t0.id} ${t0.hash}` : 'none' },
    { name: '>= 2 boundary cases with confirmed receipts (T1 and T6 are the guaranteed pair; an included T2/T5 decline also counts)', ok: includedBoundary.length >= 2, detail: includedBoundary.map((r) => `${r.id}=${r.observed}`).join(', ') || 'none' },
    { name: 'every own block reconciles (MATCHED) or is explained', ok: bv.length > 0 && bv.every((b) => (b.verdict === 'MATCHED' || b.verdict === 'PARTIAL_DEBIT') && b.budgetOk), detail: (bv.map((b) => `${b.block}:${b.verdict}${b.budgetOk ? '' : ' (budget book open)'}`).join(' ') || 'no blocks') },
    { name: 'every recorded tx matches the frozen expectation', ok: rows.length > 0 && rows.every((r) => r.ok) && coverage.length === 0, detail: `${rows.filter((r) => r.ok).length}/${rows.length}${coverage.length ? `; ${coverage.join('; ')}` : ''}` },
    { name: 'no replay misses', ok: misses.length === 0, detail: misses.length ? `${misses.length} miss(es)` : '0' },
  ];
  return { rows, blockVerdicts: bv, gates, planShaOk, ok: gates.every((g) => g.ok), misses };
}

export function renderVerify(r: VerifyResult): string[] {
  const o: string[] = [];
  for (const x of r.rows) {
    o.push(`${x.ok ? 'PASS' : 'FAIL'}  ${x.id.padEnd(3)} ${x.observed.padEnd(30)} expected ${x.expected}`);
    o.push(`      ${x.hash ?? '(no hash)'}  identity ${x.identity}`);
    if (x.explorer) o.push(`      ${x.explorer}`);
    for (const n of x.notes) o.push(`      ${n}`);
  }
  o.push('');
  for (const b of r.blockVerdicts) o.push(`block ${b.block}  ${b.verdict}  (${b.basis})`);
  o.push('');
  for (const g of r.gates) o.push(`${g.ok ? 'PASS' : 'FAIL'}  ${g.name}  [${g.detail}]`);
  for (const m of r.misses) o.push(`MISS  ${m}`);
  o.push(r.ok ? 'prove --verify: all gates PASS' : 'prove --verify: FAIL (see above)');
  return o;
}
