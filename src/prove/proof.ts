/**
 * `prove --proof <run-dir>`: renders SUBMISSION_PROOF.md from an accepted run. Read-only and keyless. Everything below the
 * stamp is derived from chain reads (LIVE or `--replay`) plus the run's own frozen files, and is byte-identical between a
 * live run and a replay; only the stamp block (client version, head block, clock) differs and says so.
 */
import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { explainRow, pairLine, reservationPair, runTxAudit, EXPLORER_TX } from '../txmode.js';
import type { Rpc } from '../rpc.js';
import type { Hex } from '../types.js';
import { groupWei, sameAddr } from '../util.js';
import { resolveLedgerPath, runVerify, type VerifyResult } from './verify.js';
import type { Ledger } from './send.js';

interface SnapAccount { address: string; granted: boolean; remainingBudgetWei: string | null; balanceWei: string; nonce: number }
interface Snap { label: string; sponsor: string; block: number; accounts: Record<string, SnapAccount>; lockedBalanceOfSponsorWei?: string }
interface PlanRow { id: string; account: string; label: string; expect: string; kind: string; gasLimit: string; maxFeePerGas: string }

export interface ProofStamp { clientVersion: string; head: string; generated: string; rowsProvenance: string; stampProvenance: string }

const wei = (x: string | bigint | null | undefined): string => (x === null || x === undefined ? 'n/a' : groupWei(typeof x === 'bigint' ? x : BigInt(x)));
const cell = (s: string): string => s.replace(/\|/g, '\\|');

export async function readStamp(rpc: Rpc, replay: boolean): Promise<ProofStamp> {
  let clientVersion = 'UNOBSERVABLE (the stamp is a live read: not available offline)';
  let head = 'UNOBSERVABLE (not available offline)';
  let stampProvenance = 'offline: the stamp could not be read';
  try {
    clientVersion = await rpc.call<string>('web3_clientVersion', [], { unpinned: true });
    head = String(BigInt(await rpc.call<string>('eth_blockNumber', [], { unpinned: true })));
    stampProvenance = 'LIVE read at generation time';
  } catch (e) {
    if (!replay) throw e;
  }
  return { clientVersion, head, generated: new Date().toISOString(), rowsProvenance: replay ? 'REPLAY (answered only from the recorded cache)' : 'LIVE', stampProvenance };
}

export interface ProofResult { markdown: string; verify: VerifyResult; ok: boolean; misses: string[] }

export async function renderProof(dir: string, rpc: Rpc, stamp: ProofStamp): Promise<ProofResult> {
  const ledgerPath = resolveLedgerPath(dir);
  const ledger = JSON.parse(readFileSync(ledgerPath, 'utf8')) as Ledger;
  const planRaw = readFileSync(join(dir, 'plan.json'));
  const planSha = createHash('sha256').update(planRaw).digest('hex');
  const plan = JSON.parse(planRaw.toString('utf8')) as { rows: PlanRow[]; frozenAt: string; reference: string };
  const planById = new Map(plan.rows.map((r) => [r.id, r]));
  const pre = JSON.parse(readFileSync(join(dir, 'snapshots', 'pre.json'), 'utf8')) as Snap;
  const post = existsSync(join(dir, 'snapshots', 'post.json')) ? (JSON.parse(readFileSync(join(dir, 'snapshots', 'post.json'), 'utf8')) as Snap) : null;
  const verify = await runVerify(dir, rpc);
  const sent = ledger.sends.filter((s) => s.hash);
  const txa = await runTxAudit({ rpc, hashes: sent.map((s) => s.hash as Hex), sponsor: ledger.sponsor as Hex, concurrency: 2 });
  const misses = [...new Set([...verify.misses, ...txa.misses])];
  const auditBy = new Map(txa.audits.map((a) => [a.hash.toLowerCase(), a]));
  const L: string[] = [];
  const pair = reservationPair(txa.audits);
  const push = (...x: string[]): void => { L.push(...x); };

  push('# SUBMISSION_PROOF', '',
    'Boundary evidence for the Pharos Build Gasless bounty (Track 2, SettleProve). Rendered by `node dist/cli.js prove --proof evidence`; every row below is re-read from the chain and re-classified by the same engine as `audit` (hash and sender re-derived from the RPC\'s own fields). The explorer links are convenience permalinks (a client-rendered page): the evidence is the RPC response, retained in `evidence/rpc-cache/` and replayable offline.', '',
    '@@HEADLINE@@',
    '## Stamp', '',
    '| field | value |', '|---|---|',
    `| web3_clientVersion (as reported by the RPC endpoint at generation time; the endpoint may be a gateway in front of the node) | ${cell(stamp.clientVersion)} |`,
    `| head block when generated | ${stamp.head} |`,
    `| generated (the boundary txs were included earlier: see their blocks below) | ${stamp.generated} |`,
    `| stamp provenance | ${stamp.stampProvenance} |`,
    `| row provenance | ${stamp.rowsProvenance} |`,
    '', '_Everything below this table is byte-identical between a LIVE render and a REPLAY render; only the stamp rows differ._', '',
    '| fixed fact | value |', '|---|---|',
    '| chain | Pharos Atlantic Testnet, chain id 688689 |',
    `| sponsor under test | ChallengeSponsor \`${ledger.sponsor}\` |`,
    `| target (reference app) | \`${plan.reference}\` |`,
    `| account A | \`${ledger.accounts.A}\` |`,
    `| account B (the control) | \`${ledger.accounts.B}\` |`,
    `| plan.json sha256 (frozen before the first send: see the gate below) | \`${planSha}\` ${planSha === ledger.planSha256 ? '(matches the send ledger)' : '(DOES NOT match the send ledger)'} |`,
    `| plan frozen at | ${plan.frozenAt} |`,
    '');

  const headIdx = L.indexOf('@@HEADLINE@@');
  L.splice(headIdx, 1, ...(pair ? ['## Headline', '', `**${pairLine(pair)}** Both transactions are in the table below; \`audit --tx\` prints the same pair for any two hashes you give it, and \`size\` is the command that picks the smaller sizing.`, ''] : []));
  push('## Gates', '', '| gate | result | detail |', '|---|---|---|');
  for (const g of verify.gates) push(`| ${cell(g.name)} | ${g.ok ? 'PASS' : 'FAIL'} | ${cell(g.detail)} |`);
  push('');

  push('## Transactions', '',
    '| id | acct | call | verdict | as planned | block | tier / identity | reserved wei | fee obligation wei | sender charge wei | tx |', '|---|---|---|---|---|---|---|---|---|---|---|');
  for (const s of sent) {
    const pr = planById.get(s.id.replace("'", ''));
    const a = auditBy.get((s.hash as string).toLowerCase());
    const r = a?.row ?? null;
    const vr = verify.rows.find((x) => x.id === s.id);
    push(`| ${s.id} | ${s.account} | ${cell(pr?.label ?? 'n/a')} | ${r?.verdict ?? vr?.observed ?? 'n/a'} | ${vr?.ok ? 'yes' : 'NO'} | ${s.blockNumber ?? 'n/a'} | ${r?.tier ?? 'n/a'} / ${a?.identity?.tier ?? 'n/a'} | ${wei(r?.reservedWei)} | ${wei(r?.feeObligationWei)} | ${wei(r?.senderChargeWei)} | [\`${(s.hash as string).slice(0, 12)}\`](${EXPLORER_TX}${s.hash}) |`);
  }
  push('', 'Full hashes:', '');
  for (const s of sent) push(`- ${s.id}: \`${s.hash}\``);
  push('');

  push('## Fee attribution, per transaction', '', '_Generated by `audit --tx` (the same text a reviewer gets for any hash)._', '');
  for (const s of sent) {
    const a = auditBy.get((s.hash as string).toLowerCase());
    push(`### ${s.id} ${a?.row?.verdict ?? ''}`, '');
    if (a?.row && a.block) for (const line of explainRow(a.row, a.block, ledger.sponsor as Hex)) push(line, '');
    else push(`Not attributed: ${a?.reasons.join('; ') ?? 'unreadable'}`, '');
  }

  push('## Account snapshots', '', `Taken by \`prove --broadcast\` before the first send (block ${pre.block}) and after the last (block ${post?.block ?? 'n/a'}).`, '',
    '| acct | granted | budget before (wei) | budget after (wei) | native balance before (wei) | native balance after (wei) | nonce |', '|---|---|---|---|---|---|---|');
  for (const k of ['A', 'B', 'C']) {
    const p = pre.accounts[k];
    const q = post?.accounts[k];
    if (!p) continue;
    push(`| ${k} | ${p.granted} | ${wei(p.remainingBudgetWei)} | ${wei(q?.remainingBudgetWei)} | ${wei(p.balanceWei)} | ${wei(q?.balanceWei)} | ${p.nonce} -> ${q?.nonce ?? 'n/a'} |`);
  }
  push('');

  // self-audit: budget fall == reservations; balance fall == sender-paid charges
  push('## Self-audit', '');
  const checks: string[] = [];
  if (post) {
    for (const k of ['A', 'B'] as const) {
      const addr = ledger.accounts[k] as string;
      const rows = sent.map((s) => auditBy.get((s.hash as string).toLowerCase())?.row).filter((r): r is NonNullable<typeof r> => !!r && sameAddr(r.sender, addr));
      const reserved = rows.reduce((x, r) => x + (r.reservedWei ?? 0n), 0n);
      const charged = rows.reduce((x, r) => x + (r.senderChargeWei ?? 0n), 0n);
      const b0 = BigInt(pre.accounts[k]!.remainingBudgetWei ?? '0');
      const b1 = BigInt(post.accounts[k]!.remainingBudgetWei ?? '0');
      const w0 = BigInt(pre.accounts[k]!.balanceWei);
      const w1 = BigInt(post.accounts[k]!.balanceWei);
      checks.push(`- Account ${k}: budget fell ${wei(b0 - b1)} wei; the reservations of its ${rows.filter((r) => r.reservedWei !== null).length} reserving tx(s) sum to ${wei(reserved)} wei: ${b0 - b1 === reserved ? 'equal' : '**NOT equal**'}.`);
      checks.push(`- Account ${k}: native balance fell ${wei(w0 - w1)} wei; its measured sender-paid charges sum to ${wei(charged)} wei: ${w0 - w1 === charged ? 'equal' : '**NOT equal**'}.`);
    }
  } else checks.push('- no post snapshot in this run directory: balance and budget equalities not checked');
  checks.push(`- Every own block reconciled: ${verify.blockVerdicts.map((b) => `${b.block} ${b.verdict}`).join(', ') || 'none'}.`);
  const cUntouched = post && pre.accounts.C && post.accounts.C ? pre.accounts.C.nonce === post.accounts.C.nonce && pre.accounts.C.balanceWei === post.accounts.C.balanceWei && pre.accounts.C.remainingBudgetWei === post.accounts.C.remainingBudgetWei : null;
  checks.push(`- Quota: ${ledger.sends.filter((s) => s.state === 'included').length} included txs, ${ledger.sends.filter((s) => s.state !== 'included').length} not included; account C ${cUntouched === null ? 'not compared (no C snapshot)' : cUntouched ? 'untouched (nonce, balance and budget identical before and after)' : '**CHANGED between the snapshots**'}.`);
  push(...checks, '');
  push('### What this file does not claim', '',
    '- It does not claim mainnet behaviour, or anything about transactions that are not listed here.',
    '- "Vault charged = owed" is observed from `lockedBalanceOf` at N-1 and N plus the absence of any registry write among the block\'s transactions and logs; `debug_trace*` is disabled on the public RPC, so a hidden write cannot be excluded by trace.',
    '- The decline rows (T2/T5) show what the endpoint\'s node did when they were included. The sponsored-transaction proposal (https://github.com/PharosNetwork/pharos-proposal/blob/main/proposals/sponsored_transaction.md) says: "A transaction that fails a funding check or payer authorization is invalid and MUST NOT be included in a valid block." We read a sponsor decline as a payer-authorization failure: the proposal defines contract payer authorization as a `willPay` call that succeeds and returns `true`, and says a failed authorization produces no receipt, fee charge or nonce increment. The node instead included T2/T5 with status 0 and charged the sender, so these two rows are a documentation-versus-chain observation on one client version, not a defect claim.',
    '- Tier VERIFIED on a decline says who paid (the sender\'s balance equation closed), not why the sponsor did not approve it; the node does not expose the reason.',
    '- The sponsor and registry function names (willPay, checkPayment, lockedBalanceOf, remainingBudgetWei, granted) are those of the starter kit\'s published ABI (abi/contracts.json); this repo re-derives each selector from its signature and confirms it against live results. The registry getter maxGasPriceOf is not in that file.',
    '', '## Reproduce', '',
    '```', 'npm ci && npm run build', 'npm run verify-boundaries                                  # LIVE: re-reads these hashes from the chain',
    'node dist/cli.js prove --verify evidence --replay evidence/rpc-cache   # OFFLINE, same verdicts',
    'node dist/cli.js audit --tx <hash> --replay evidence/rpc-cache         # who paid / quota / why, one hash', '```', '');
  return { markdown: L.join('\n'), verify, ok: verify.ok && misses.length === 0 && !checks.some((c) => c.includes('NOT equal')), misses };
}
