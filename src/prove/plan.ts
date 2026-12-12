/**
 * `prove` dry run: the boundary plan T0-T6 of build-plan section 2, each send predicted with the sponsor's own
 * `checkPayment` and an `eth_call` with `payer`, the caps checked, plus a read-only reviewer preflight.
 * READS ONLY. This module never imports a signer and never reads a private-key variable; the send path is not built here.
 */
import { SELECTORS } from '../abi.js';
import { Rpc, RpcError } from '../rpc.js';
import { CHAIN_ID, checkPayment, computeSize, encodeContextCall, payerCall, GWEI, type PaymentContext, type PaymentPreview, type SizePlan } from '../sizer.js';
import type { Hex } from '../types.js';
import { big, pad32 } from '../util.js';
import { CAPS, checkCaps, type Account, type CapReport, type CapSend } from './budget.js';

export const REFERENCE_APP_DEFAULT: Hex = '0x8C8bd92385A2945b1C9Dc3e6E33b4b24E09c0983';
/** K2 anchor: the first activity block's predecessor; a state read here proves the node's history depth reaches it. */
export const HISTORY_PROBE_BLOCK = 34_256_291;
/** a 0x53 tx from the pinned window, used only to show the endpoint returns `payer` */
export const KNOWN_0X53_TX: Hex = '0x62cbe53cad7ede5af70ebf15e40339182e0b6286352eb3b10d6d0e434c56be6a';

export interface PlanEnv { A: Hex; B: Hex; C?: Hex; sponsor: Hex; reference: Hex }

export interface PlanRow {
  id: string;
  account: Account;
  sender: Hex;
  label: string;
  kind: '0x53' | '0x2';
  expect: string;
  expectApproved: boolean;
  gasLimit: bigint;
  maxFeePerGas: bigint;
  /** gasLimit x maxFeePerGas, counted against the caps even for an expected decline */
  reserveWorstCaseWei: bigint;
  /** the inner call (target, value, calldata) or, for T6, the willPay calldata sent to the sponsor */
  call: { to: Hex; value: bigint; data: Hex };
  check: PaymentPreview | null;
  predictor: string;
  predictorOk: boolean;
  notes: string[];
}

export interface PreflightAccount { account: Account; address: Hex; granted: boolean | null; remainingBudgetWei: bigint | null; nonce: bigint; balanceWei: bigint }

export interface Preflight {
  head: number;
  baseFeeWei: bigint;
  maxGasPriceWei: bigint;
  chainId: bigint;
  payerSupported: boolean;
  historyProbe: { block: number; readable: boolean };
  accounts: PreflightAccount[];
  /** worst-case sender-paid fees of the plan, per account (declines at gasLimit x maxFee, T6's own tx) */
  senderPaidWorstCaseWei: { A: bigint; B: bigint };
  problems: string[];
}

export interface PlanResult { sponsor: Hex; reference: Hex; size: SizePlan; rows: PlanRow[]; caps: CapReport; preflight: Preflight; t6GasEstimate: bigint | null; populationFloor: bigint | null }

export const runData = (n: bigint): Hex => `${SELECTORS.run}${n.toString(16).padStart(64, '0')}` as Hex;
export const callOk = async (rpc: Rpc, body: Record<string, unknown>, block: string): Promise<{ ok: boolean; err: string | null; out: string | null }> => {
  try { return { ok: true, err: null, out: await rpc.call<string>('eth_call', [body, block]) }; }
  catch (e) { if (e instanceof RpcError) return { ok: false, err: e.message, out: null }; throw e; }
};
const boolAt = async (rpc: Rpc, to: Hex, data: Hex, block: string): Promise<boolean | null> => {
  const r = await callOk(rpc, { to, data }, block);
  return r.ok && r.out ? BigInt(r.out) !== 0n : null;
};
const uintAt = async (rpc: Rpc, to: Hex, data: Hex, block: string): Promise<bigint | null> => {
  const r = await callOk(rpc, { to, data }, block);
  return r.ok && r.out && r.out.length >= 66 ? BigInt(r.out.slice(0, 66)) : null;
};

export async function buildPlan(rpc: Rpc, env: PlanEnv, opts: { populationFloor?: bigint | null } = {}): Promise<PlanResult> {
  const floor = opts.populationFloor ?? null;
  const t0Data = runData(1n);
  const size = await computeSize(rpc, { sponsor: env.sponsor, sender: env.B, target: env.reference, data: t0Data, margin: 0.1, k: 2, minFeeWei: GWEI, gasFloor: floor ?? undefined });
  const block = `0x${size.block.toString(16)}`;
  const problems: string[] = [];
  if (size.minGas === null) problems.push('run(1) fails with payer even at the sponsor gas cap: T0 cannot be sized');
  const ourGas = size.ours.gasLimit;
  const ourFee = size.ours.maxFeePerGas;
  const ctx = (sender: Hex, nonce: bigint, gas: bigint, fee: bigint, to: Hex, data: Hex, value = 0n): PaymentContext => ({
    chainId: CHAIN_ID, sender, nonce, gasLimit: gas, maxFeePerGas: fee, maxPriorityFeePerGas: 0n, calls: [{ to, value, data }], payerData: '0x',
  });
  const nA = (await accountState(rpc, env.A, env.sponsor, block)).nonce;
  const nB = (await accountState(rpc, env.B, env.sponsor, block)).nonce;

  const rows: PlanRow[] = [];
  const addSponsored = async (id: string, account: Account, label: string, c: PaymentContext, expect: string, approve: boolean, kind: 'ok' | 'revert' | 'decline'): Promise<void> => {
    const sender = c.sender;
    let check: PaymentPreview | null = null;
    const notes: string[] = [];
    try { check = await checkPayment(rpc, env.sponsor, c, block); } catch (e) { if (e instanceof RpcError) notes.push(`checkPayment error: ${e.message}`); else throw e; }
    let predictor: string;
    let ok: boolean;
    if (kind === 'decline') {
      const d = check?.decision ?? 'error';
      predictor = d === 'Approved' ? 'unexpected: Approved' : `would-decline: ${d}`;
      ok = check !== null && d !== 'Approved';
    } else {
      const call = await callOk(rpc, payerCall({ from: sender, to: c.calls[0]!.to, data: c.calls[0]!.data, value: c.calls[0]!.value }, env.sponsor, c.gasLimit, c.maxFeePerGas), block);
      const approved = check?.decision === 'Approved';
      if (kind === 'ok') { predictor = approved && call.ok ? 'ok' : `unexpected: ${check?.decision ?? 'error'} / eth_call ${call.ok ? 'ok' : 'reverts'}`; ok = approved && call.ok; }
      else { predictor = approved && !call.ok ? 'would-revert' : `unexpected: ${check?.decision ?? 'error'} / eth_call ${call.ok ? 'succeeds' : 'reverts'}`; ok = approved && !call.ok; if (call.err) notes.push(`eth_call reverts, as predicted (node message: "${call.err.trim() || 'no reason string'}")`); }
    }
    rows.push({ id, account, sender, label, kind: '0x53', expect, expectApproved: approve, gasLimit: c.gasLimit, maxFeePerGas: c.maxFeePerGas, reserveWorstCaseWei: c.gasLimit * c.maxFeePerGas, call: { ...c.calls[0]! }, check, predictor, predictorOk: ok, notes });
  };

  await addSponsored('T0', 'B', 'B control: run(1) sized by `size`', ctx(env.B, nB, ourGas, ourFee, env.reference, t0Data), 'SPONSORED_OK', true, 'ok');
  await addSponsored('T1', 'A', 'A run(0): approved, target reverts', ctx(env.A, nA, ourGas, ourFee, env.reference, runData(0n)), 'APPROVED_TARGET_REVERTED', true, 'revert');

  // T6: direct willPay, a self-describing context reserving 21,000 gwei at 1 gwei
  const t6Ctx = ctx(env.A, nA + 1n, 21_000n, GWEI, env.reference, t0Data);
  const t6Check = await checkPayment(rpc, env.sponsor, t6Ctx, block).catch((e) => { if (e instanceof RpcError) return null; throw e; });
  const t6Call = await callOk(rpc, { from: env.A, to: env.sponsor, data: encodeContextCall(SELECTORS.willPay, t6Ctx) }, block);
  const t6Gas = await rpc.call<string>('eth_estimateGas', [{ from: env.A, to: env.sponsor, data: encodeContextCall(SELECTORS.willPay, t6Ctx) }, block]).then(big, (e) => { if (e instanceof RpcError) return null; throw e; });
  const t6Ok = t6Call.ok && t6Call.out !== null && BigInt(t6Call.out) !== 0n;
  rows.push({
    id: 'T6', account: 'A', sender: env.A, label: 'A direct willPay (self-paid, type 0x2)', kind: '0x2', expect: 'RESERVED_WITHOUT_SPONSORED_TX', expectApproved: false,
    gasLimit: t6Gas !== null ? (t6Gas * 110n + 99n) / 100n : 0n, maxFeePerGas: ourFee, reserveWorstCaseWei: t6Ctx.gasLimit * t6Ctx.maxFeePerGas, call: { to: env.sponsor, value: 0n, data: encodeContextCall(SELECTORS.willPay, t6Ctx) }, check: t6Check,
    predictor: t6Ok ? 'direct-reserve' : `unexpected: eth_call willPay ${t6Call.ok ? 'returned false' : 'reverts'}`, predictorOk: t6Ok,
    notes: t6Gas === null ? ['eth_estimateGas for the willPay tx failed'] : [`the tx's own gas = estimate ${t6Gas} + 10%; A pays it itself`],
  });

  await addSponsored('T2', 'A', 'A run(1) with value 1', ctx(env.A, nA + 2n, ourGas, ourFee, env.reference, t0Data, 1n), 'DECLINED_SENDER_PAID | REJECTED_BEFORE_INCLUSION | NOT_INCLUDED', false, 'decline');
  await addSponsored('T5', 'A', 'A ping() (selector not allowed)', ctx(env.A, nA + 3n, ourGas, ourFee, env.reference, SELECTORS.ping), 'DECLINED_SENDER_PAID | REJECTED_BEFORE_INCLUSION | NOT_INCLUDED', false, 'decline');
  const kit = size.kitDefault;
  await addSponsored('T3', 'A', 'A run(1) at kit-default sizing (optional)', ctx(env.A, nA + 4n, kit.gasLimit, kit.maxFeePerGas, env.reference, t0Data), 'SPONSORED_OK', true, 'ok');
  await addSponsored('T4', 'A', 'A run(1) at `size` output (optional)', ctx(env.A, nA + 5n, ourGas, ourFee, env.reference, t0Data), 'SPONSORED_OK', true, 'ok');

  const kitFeeOverCap = size.maxGasPriceWei > 0n && kit.maxFeePerGas > size.maxGasPriceWei;
  if (kitFeeOverCap) rows.find((r) => r.id === 'T3')!.notes.push(`kit-default fee exceeds maxGasPriceOf: T3 would be SKIPPED, not clamped`);

  const capSends: CapSend[] = rows.map((r) => ({ id: r.id, account: r.account, kind: r.kind, expectApproved: r.expectApproved, reserveWorstCaseWei: r.reserveWorstCaseWei }));
  const caps = checkCaps(capSends);
  const preflight = await buildPreflight(rpc, env, size, rows, caps, block, problems);
  if (t6Gas === null) problems.push('eth_estimateGas for the T6 willPay tx failed: its own fee cannot be budgeted');
  return { sponsor: env.sponsor, reference: env.reference, size, rows, caps, preflight, t6GasEstimate: t6Gas, populationFloor: floor };
}

export async function accountState(rpc: Rpc, a: Hex, sponsor: Hex, block: string): Promise<{ granted: boolean | null; remaining: bigint | null; nonce: bigint; balance: bigint }> {
  const granted = await boolAt(rpc, sponsor, `${SELECTORS.granted}${pad32(a)}` as Hex, block);
  const remaining = await uintAt(rpc, sponsor, `${SELECTORS.remainingBudgetWei}${pad32(a)}` as Hex, block);
  const nonce = big(await rpc.call<string>('eth_getTransactionCount', [a, block]));
  const balance = big(await rpc.call<string>('eth_getBalance', [a, block]));
  return { granted, remaining, nonce, balance };
}

async function buildPreflight(rpc: Rpc, env: PlanEnv, size: SizePlan, rows: PlanRow[], caps: CapReport, block: string, problems: string[]): Promise<Preflight> {
  const accounts: PreflightAccount[] = [];
  for (const [account, address] of [['A', env.A], ['B', env.B], ...(env.C ? [['C', env.C] as const] : [])] as const) {
    const s = await accountState(rpc, address, env.sponsor, block);
    accounts.push({ account, address, granted: s.granted, remainingBudgetWei: s.remaining, nonce: s.nonce, balanceWei: s.balance });
  }
  const worst = { A: 0n, B: 0n };
  for (const r of rows) {
    const senderPaid = r.kind === '0x2' ? r.gasLimit * r.maxFeePerGas : r.expect.startsWith('DECLINED') ? r.gasLimit * r.maxFeePerGas : 0n;
    if (r.account === 'A' || r.account === 'B') worst[r.account] += senderPaid;
  }
  for (const a of accounts) {
    if (a.account === 'C') continue;
    if (a.granted !== true) problems.push(`account ${a.account} (${a.address}) is not granted on sponsor ${env.sponsor}: pass --sponsor with the sponsor your accounts are granted on`);
    const need = caps.reservedWei[a.account];
    if (a.granted && a.remainingBudgetWei !== null && a.remainingBudgetWei < need) problems.push(`account ${a.account} remaining budget ${a.remainingBudgetWei} wei is below the plan's worst-case reservation sum ${need} wei`);
    if (a.balanceWei < worst[a.account]) problems.push(`account ${a.account} native balance ${a.balanceWei} wei is below the worst-case sender-paid fees ${worst[a.account]} wei`);
  }
  const tx = await rpc.call<{ payer?: string } | null>('eth_getTransactionByHash', [KNOWN_0X53_TX]);
  const payerSupported = !!tx?.payer;
  if (!payerSupported) problems.push('this RPC does not return `payer` on a known type-0x53 tx: classification would be blind');
  const probe = await uintAt(rpc, '0x6971878d08a820dcd2ac83a879752788ade4f6c5', `${SELECTORS.lockedBalanceOf}${pad32(env.sponsor)}` as Hex, `0x${HISTORY_PROBE_BLOCK.toString(16)}`);
  const chainId = big(await rpc.call<string>('eth_chainId', []));
  if (chainId !== CHAIN_ID) problems.push(`eth_chainId ${chainId} is not ${CHAIN_ID} (Atlantic)`);
  return { head: size.block, baseFeeWei: size.baseFeeWei, maxGasPriceWei: size.maxGasPriceWei, chainId, payerSupported, historyProbe: { block: HISTORY_PROBE_BLOCK, readable: probe !== null }, accounts, senderPaidWorstCaseWei: worst, problems };
}
