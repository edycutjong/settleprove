import { parseArgs } from 'node:util';
import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import { CHALLENGE_SPONSOR } from '../chain.js';
import { Rpc } from '../rpc.js';
import { groupWei, jsonReplacer } from '../util.js';
import type { Hex } from '../types.js';
import { Usage, isAddr, rpcLabel } from '../common.js';
import { buildPlan, REFERENCE_APP_DEFAULT, type PlanResult } from './plan.js';
import { CAPS } from './budget.js';

const gwei = (w: bigint): string => `${w / 1_000_000_000n}.${(w % 1_000_000_000n).toString().padStart(9, '0').replace(/0+$/, '') || '0'}`;
const DISABLED = ['broadcast', 'no-send', 'verify', 'proof'] as const;

/** Largest gasUsed seen for this exact calldata among status-1 SPONSORED_OK rows of an `audit --jsonl` file (the T0 gas floor input). */
export function populationFloor(path: string, calldata: string): bigint | null {
  let max = 0n;
  for (const line of readFileSync(path, 'utf8').split('\n')) {
    if (!line.startsWith('{')) continue;
    const r = JSON.parse(line) as { kind: string; verdict?: string; input?: string; gasUsed?: string; status?: number };
    if (r.kind === 'tx' && r.verdict === 'SPONSORED_OK' && r.input?.toLowerCase() === calldata.toLowerCase() && r.gasUsed && BigInt(r.gasUsed) > max) max = BigInt(r.gasUsed);
  }
  return max === 0n ? null : (max * 110n + 99n) / 100n;
}

export function renderPlan(p: PlanResult): string[] {
  const o: string[] = [];
  const pf = p.preflight;
  o.push(`reviewer preflight (read-only, block ${pf.head}, sponsor ${p.sponsor})`);
  o.push('  account  granted  remaining budget (wei)      nonce  native balance (wei)');
  for (const a of pf.accounts) o.push(`  ${a.account}        ${String(a.granted).padEnd(7)}  ${groupWei(a.remainingBudgetWei ?? 0n).padStart(24)}  ${String(a.nonce).padStart(5)}  ${groupWei(a.balanceWei).padStart(20)}`);
  o.push(`  worst-case sender-paid fees of the plan: A ${groupWei(pf.senderPaidWorstCaseWei.A)} wei, B ${groupWei(pf.senderPaidWorstCaseWei.B)} wei`);
  o.push(`  maxGasPriceOf ${gwei(pf.maxGasPriceWei)} gwei | base fee ${gwei(pf.baseFeeWei)} gwei | chain ${pf.chainId} | payer returned by this RPC: ${pf.payerSupported ? 'yes' : 'NO'} | state at block ${pf.historyProbe.block}: ${pf.historyProbe.readable ? 'readable' : 'NOT readable (pruned)'}`);
  for (const pr of pf.problems) o.push(`  PROBLEM: ${pr}`);
  o.push('');
  o.push('plan (dry run: nothing is signed or sent; --broadcast is not built in this release)');
  o.push('  id  acct  call                                      gas x maxFee (wei)              reserve (wei)   checkPayment / predictor');
  for (const r of p.rows) {
    const reserve = r.check && r.check.decision === 'Approved' ? groupWei(r.check.reserveWei) : `<= ${groupWei(r.reserveWorstCaseWei)}`;
    const dec = r.check ? r.check.decision : 'n/a';
    o.push(`  ${r.id.padEnd(3)} ${r.account.padEnd(5)} ${r.label.padEnd(41)} ${`${r.gasLimit} x ${groupWei(r.maxFeePerGas)}`.padEnd(30)}  ${reserve.padStart(22)}   ${dec}: ${r.predictor}${r.predictorOk ? '' : '  <-- MISMATCH'}`);
    o.push(`      expect ${r.expect}`);
    for (const n of r.notes) o.push(`      note: ${n}`);
  }
  o.push('');
  const c = p.caps;
  o.push(`caps (build-plan section 2): ${c.counts.sponsored53}/${CAPS.sponsored53} type-0x53, ${c.counts.direct}/${CAPS.direct} direct willPay, ${c.counts.total}/${CAPS.totalSends} sends, ${c.counts.approved}/${CAPS.approvedReservations} approved reservations; worst case A ${groupWei(c.reservedWei.A)} / ${groupWei(CAPS.reservedWeiA)} wei, B ${groupWei(c.reservedWei.B)} / ${groupWei(CAPS.reservedWeiB)} wei  ${c.ok ? 'OK' : 'BREACH'}`);
  for (const v of c.violations) o.push(`  CAP VIOLATION: ${v}`);
  o.push(`T0 gas floor from the population: ${p.populationFloor !== null ? p.populationFloor : 'none supplied (pass --population <audit.jsonl>)'}`);
  return o;
}

export async function cmdProve(argv: string[]): Promise<number> {
  const { values: v } = parseArgs({
    args: argv,
    options: {
      sponsor: { type: 'string' }, rpc: { type: 'string' }, ci: { type: 'boolean' }, population: { type: 'string' }, 'plan-out': { type: 'string' },
      broadcast: { type: 'boolean' }, 'no-send': { type: 'boolean' }, verify: { type: 'string' }, proof: { type: 'string' },
    },
    strict: true,
  });
  for (const f of DISABLED) if (v[f] !== undefined) throw new Usage(`--${f} is not built in this release (the dry run is the only prove mode; the send path arrives with the boundary run)`);
  const sponsor = (v.sponsor ?? process.env.PHAROS_SPONSOR ?? CHALLENGE_SPONSOR) as string;
  if (!isAddr(sponsor)) throw new Usage('--sponsor must be a 20-byte hex address');
  const addr = (name: string): Hex | undefined => {
    const x = process.env[name];
    if (x === undefined || x === '') return undefined;
    if (!isAddr(x)) throw new Usage(`${name} must be a 20-byte hex address`);
    return x;
  };
  const A = addr('PHAROS_ADDR_A');
  const B = addr('PHAROS_ADDR_B');
  if (!A || !B) throw new Usage('set PHAROS_ADDR_A and PHAROS_ADDR_B to your two PUBLIC account addresses (the dry run needs no keys: set -a; source ./my.env; set +a)');
  if (A.toLowerCase() === B.toLowerCase()) throw new Usage('PHAROS_ADDR_A and PHAROS_ADDR_B must be different accounts');
  const reference = (process.env.PHAROS_REFERENCE_APP || REFERENCE_APP_DEFAULT) as string;
  if (!isAddr(reference)) throw new Usage('PHAROS_REFERENCE_APP must be a 20-byte hex address');
  const popPath = v.population ?? (existsSync('evidence/audit-pinned-window.jsonl') ? 'evidence/audit-pinned-window.jsonl' : undefined);
  const t0Data = '0xa444f5e90000000000000000000000000000000000000000000000000000000000000001';
  const floor = popPath ? populationFloor(popPath, t0Data) : null;
  const rpc = new Rpc({ url: v.rpc ?? process.env.PHAROS_RPC_URL });
  const plan = await buildPlan(rpc, { A, B, C: addr('PHAROS_ADDR_C'), sponsor: sponsor as Hex, reference: reference as Hex }, { populationFloor: floor });
  if (v['plan-out']) writeFileSync(v['plan-out'], JSON.stringify({ kind: 'plan', dryRun: true, ...plan }, jsonReplacer, 2) + '\n');
  if (v.ci) process.stdout.write(JSON.stringify({ kind: 'plan', dryRun: true, ...plan }, jsonReplacer) + '\n');
  else {
    process.stderr.write(`settleprove prove (dry run)  rpc ${rpcLabel(v.rpc ?? process.env.PHAROS_RPC_URL)}  LIVE ${rpc.stats.liveRequests} requests\n`);
    process.stdout.write(renderPlan(plan).join('\n') + '\n');
  }
  const bad = plan.rows.some((r) => !r.predictorOk) || !plan.caps.ok || plan.preflight.problems.length > 0;
  return bad ? 1 : 0;
}
