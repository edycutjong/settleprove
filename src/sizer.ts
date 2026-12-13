/**
 * `size`: what should a sponsored call reserve? Two levers, both measured against the live sponsor:
 *   gas: bisect the smallest gasLimit at which `eth_call` (with `payer`, through the raw wrapper) succeeds, add a margin;
 *   fee: maxFeePerGas = k x base fee (>= the observed pool floor), clamped to the sponsor's `maxGasPriceOf`.
 * The sponsor's own `checkPayment` is then asked what each choice reserves. Nothing here sends a transaction.
 */
import { encodeAbiParameters, decodeAbiParameters, type AbiParameter } from 'viem';
import { DECISIONS, SELECTORS } from './abi.js';
import { Rpc, RpcError } from './rpc.js';
import type { Hex } from './types.js';
import { big, pad32, ratio1dp } from './util.js';

export const CHAIN_ID = 688689n;
export const GWEI = 1_000_000_000n;
/** Kit fallback gas when estimation fails, read from the kit source in P1a (specs build-plan "P1a results"). */
export const KIT_FALLBACK_GAS = 150_000n;
export const KIT_GAS_BUFFER_PCT = 120n;

export interface PaymentContext {
  chainId: bigint;
  sender: Hex;
  nonce: bigint;
  gasLimit: bigint;
  maxFeePerGas: bigint;
  maxPriorityFeePerGas: bigint;
  calls: { to: Hex; value: bigint; data: Hex }[];
  payerData: Hex;
}

export const CTX_TYPE: AbiParameter = {
  type: 'tuple',
  components: [
    { name: 'chainId', type: 'uint256' }, { name: 'sender', type: 'address' }, { name: 'nonce', type: 'uint64' },
    { name: 'gasLimit', type: 'uint64' }, { name: 'maxFeePerGas', type: 'uint256' }, { name: 'maxPriorityFeePerGas', type: 'uint256' },
    { name: 'calls', type: 'tuple[]', components: [{ name: 'to', type: 'address' }, { name: 'value', type: 'uint256' }, { name: 'data', type: 'bytes' }] },
    { name: 'payerData', type: 'bytes' },
  ],
};

const ctxTuple = (c: PaymentContext) => ({ ...c });

/** ABI-encoded `checkPayment(ctx)` / `willPay(ctx)` calldata. */
export function encodeContextCall(selector: Hex, c: PaymentContext): Hex {
  return `${selector}${encodeAbiParameters([CTX_TYPE], [ctxTuple(c)]).slice(2)}` as Hex;
}

export interface PaymentPreview {
  decision: (typeof DECISIONS)[number] | `Unknown(${number})`;
  /** what the sponsor would reserve for this context */
  reserveWei: bigint;
  /** the budget BEFORE this reservation (`availableWei`; not the event's post-reservation `remainingWei`) */
  availableWei: bigint;
}

export async function checkPayment(rpc: Rpc, sponsor: Hex, c: PaymentContext, block: string): Promise<PaymentPreview> {
  const out = await rpc.call<string>('eth_call', [{ to: sponsor, data: encodeContextCall(SELECTORS.checkPayment, c) }, block]);
  const [d, reserve, avail] = decodeAbiParameters([{ type: 'uint8' }, { type: 'uint256' }, { type: 'uint256' }], out as Hex);
  return { decision: DECISIONS[d] ?? `Unknown(${d})`, reserveWei: reserve, availableWei: avail };
}

export interface CallSpec { from: Hex; to: Hex; data: Hex; value?: bigint }

const hexq = (n: bigint): string => `0x${n.toString(16)}`;

/** Raw `eth_call` body with `payer`, built by hand so the wrapper cannot drop the non-standard field. */
export function payerCall(spec: CallSpec, sponsor: Hex | null, gas: bigint, maxFee: bigint): Record<string, unknown> {
  const o: Record<string, unknown> = {
    from: spec.from, to: spec.to, data: spec.data, value: hexq(spec.value ?? 0n), gas: hexq(gas), maxFeePerGas: hexq(maxFee), maxPriorityFeePerGas: '0x0',
  };
  if (sponsor) { o.payer = sponsor; o.payerData = '0x'; }
  return o;
}

async function succeeds(rpc: Rpc, body: Record<string, unknown>, block: string): Promise<boolean> {
  try {
    await rpc.call('eth_call', [body, block]);
    return true;
  } catch (e) {
    // only an execution failure is a "no" from the bisection; any other RPC error (refused request, rate limit,
    // missing state) says nothing about the call and aborts instead of being read as "too little gas"
    if (e instanceof RpcError && isExecutionFailure(e)) return false;
    throw e;
  }
}

/** Execution failures as Atlantic reports them (measured 2026-12-13 with eth_call + payer on run(1)):
 *  too little gas -> -32015 "The execution has run out of gas."; a revert -> 3 "execution reverted". */
export const isExecutionFailure = (e: RpcError): boolean =>
  e.code === 3 || e.code === -32015 || (e.code === -32000 && /execution reverted|out of gas/i.test(e.message));

/** Smallest gas at which the call succeeds, or null when it fails even at `hi` (it reverts regardless of gas). */
export async function bisectMinGas(rpc: Rpc, spec: CallSpec, sponsor: Hex, maxFee: bigint, block: string, lo = 21_000n, hi = 300_000n): Promise<{ gas: bigint; probes: number } | null> {
  let probes = 1;
  if (!(await succeeds(rpc, payerCall(spec, sponsor, hi, maxFee), block))) return null;
  while (lo < hi) {
    const mid = (lo + hi) / 2n;
    probes++;
    if (await succeeds(rpc, payerCall(spec, sponsor, mid, maxFee), block)) hi = mid;
    else lo = mid + 1n;
  }
  return { gas: hi, probes };
}

export interface SizeInput {
  sponsor: Hex;
  sender: Hex;
  target: Hex;
  data: Hex;
  value?: bigint;
  /** gas margin over the smallest succeeding gas (0.10 = +10%) */
  margin: number;
  /** fee cap = k x base fee */
  k: number;
  /** lowest maxFeePerGas the pool has been seen to admit (K4: 1 gwei) */
  minFeeWei: bigint;
  /** raise gasLimit to at least this (T0 rule: ceil(1.10 x the largest gasUsed observed for this calldata)) */
  gasFloor?: bigint;
  /** a receipt-anchored fee obligation: hash of a tx that made the same call */
  likeHash?: Hex;
}

export interface SizePlan {
  block: number;
  baseFeeWei: bigint;
  gasPriceWei: bigint;
  maxGasPriceWei: bigint;
  maxGasLimitPerTx: bigint;
  nonce: bigint;
  minGas: bigint | null;
  probes: number;
  kitDefault: { gasLimit: bigint; maxFeePerGas: bigint; gasSource: 'estimate x 1.2' | 'fallback'; preview: PaymentPreview | null; previewError: string | null };
  ours: { gasLimit: bigint; maxFeePerGas: bigint; preview: PaymentPreview | null; previewError: string | null; feeClamped: boolean; refused: string | null };
  obligation: { wei: bigint; source: 'receipt' | 'estimate'; gasUsed: bigint; price: bigint } | null;
  likeHash: Hex | null;
  notes: string[];
}

const ceilMul = (n: bigint, num: bigint, den: bigint): bigint => (n * num + den - 1n) / den;
/** margin like 0.10 -> exact per-mille bigint multiplier (no float rounding on wei-scale values). */
const pm = (x: number): bigint => BigInt(Math.round(x * 1000));

export async function computeSize(rpc: Rpc, inp: SizeInput): Promise<SizePlan> {
  const notes: string[] = [];
  const head = Number(BigInt(await rpc.call<string>('eth_blockNumber', [], { unpinned: true })));
  const block = `0x${head.toString(16)}`;
  const hdr = await rpc.call<{ baseFeePerGas?: string }>('eth_getBlockByNumber', [block, false]);
  if (!hdr?.baseFeePerGas) throw new Error(`block ${block} has no baseFeePerGas: cannot size a fee cap (a missing base fee is never read as 0)`);
  const baseFee = big(hdr.baseFeePerGas);
  const gasPrice = big(await rpc.call<string>('eth_gasPrice', [], { unpinned: true }));
  const rd = async (sel: Hex, arg?: Hex): Promise<bigint> => big(await rpc.call<string>('eth_call', [{ to: inp.sponsor, data: `${sel}${arg ? pad32(arg) : ''}` }, block]));
  const maxGasLimitPerTx = await rd(SELECTORS.maxGasLimitPerTx);
  const registry = `0x${(await rpc.call<string>('eth_call', [{ to: inp.sponsor, data: SELECTORS.registry }, block])).slice(-40)}` as Hex;
  const maxGasPriceWei = big(await rpc.call<string>('eth_call', [{ to: registry, data: `${SELECTORS.maxGasPriceOf}${pad32(inp.sponsor)}` }, block]));
  const nonce = big(await rpc.call<string>('eth_getTransactionCount', [inp.sender, block])); // same block as checkPayment

  // ours: fee lever first (the bisection needs a fee cap), then the gas lever
  let fee = ceilMul(baseFee, pm(inp.k), 1000n);
  if (fee < inp.minFeeWei) fee = inp.minFeeWei;
  let clamped = false;
  if (maxGasPriceWei > 0n && fee > maxGasPriceWei) { fee = maxGasPriceWei; clamped = true; }
  let refused: string | null = null;
  if (baseFee > fee) refused = `base fee ${baseFee} wei exceeds the clamped fee cap ${fee} wei: the pool would not admit it`;

  const spec: CallSpec = { from: inp.sender, to: inp.target, data: inp.data, value: inp.value };
  const hi = maxGasLimitPerTx > 0n ? maxGasLimitPerTx : 300_000n;
  const found = await bisectMinGas(rpc, spec, inp.sponsor, fee, block, 21_000n, hi);
  let oursGas = 0n;
  if (found) {
    oursGas = ceilMul(found.gas, 1000n + pm(inp.margin), 1000n);
    if (inp.gasFloor !== undefined && oursGas < inp.gasFloor) { oursGas = inp.gasFloor; notes.push(`gas raised to the supplied floor ${inp.gasFloor}`); }
    if (oursGas > hi) oursGas = hi;
  } else notes.push(`the call fails with payer at gas ${hi} (revert regardless of gas): nothing to size; the numbers below are for the kit-default only`);

  // kit default (lib/gas_sizer.mjs at 9e5d8d65): maxFee = max(defaultMaxFeeGwei 1 gwei, eth_gasPrice, baseFee + defaultTipGwei);
  // config.atlantic.json sets the tip to 0, so baseFee + tip = baseFee; gas = ceil(estimate x 1.2) or fallbackGasLimit 150,000
  let est: bigint | null = null;
  try {
    est = big(await rpc.call<string>('eth_estimateGas', [{ ...payerCall(spec, inp.sponsor, hi, fee) }, block]));
  } catch (e) {
    if (!(e instanceof RpcError)) throw e;
  }
  const kitFee = [GWEI, gasPrice, baseFee].reduce((a, b) => (b > a ? b : a));
  const kitGas = est !== null && est > 0n ? ceilMul(est, KIT_GAS_BUFFER_PCT, 100n) : KIT_FALLBACK_GAS;

  const ctxFor = (gasLimit: bigint, maxFee: bigint): PaymentContext => ({
    chainId: CHAIN_ID, sender: inp.sender, nonce, gasLimit, maxFeePerGas: maxFee, maxPriorityFeePerGas: 0n,
    calls: [{ to: inp.target, value: inp.value ?? 0n, data: inp.data }], payerData: '0x',
  });
  const preview = async (g: bigint, f: bigint): Promise<{ p: PaymentPreview | null; err: string | null }> => {
    try { return { p: await checkPayment(rpc, inp.sponsor, ctxFor(g, f), block), err: null }; }
    catch (e) { if (e instanceof RpcError) return { p: null, err: e.message }; throw e; }
  };
  const kp = await preview(kitGas, kitFee);
  const op = found ? await preview(oursGas, fee) : { p: null, err: null };

  // fee obligation S: a receipt when supplied, else estimate = smallest succeeding gas x effective price now (base fee, tip 0)
  let obligation: SizePlan['obligation'] = null;
  if (inp.likeHash) {
    const r = await rpc.call<{ gasUsed: string; effectiveGasPrice?: string } | null>('eth_getTransactionReceipt', [inp.likeHash]);
    if (r?.effectiveGasPrice) obligation = { wei: big(r.gasUsed) * big(r.effectiveGasPrice), source: 'receipt', gasUsed: big(r.gasUsed), price: big(r.effectiveGasPrice) };
    else notes.push(`--like ${inp.likeHash}: no receipt with effectiveGasPrice; falling back to the estimate`);
  }
  if (!obligation && found) obligation = { wei: found.gas * baseFee, source: 'estimate', gasUsed: found.gas, price: baseFee };

  return {
    block: head, baseFeeWei: baseFee, gasPriceWei: gasPrice, maxGasPriceWei, maxGasLimitPerTx, nonce, minGas: found?.gas ?? null, probes: found?.probes ?? 0,
    kitDefault: { gasLimit: kitGas, maxFeePerGas: kitFee, gasSource: est !== null && est > 0n ? 'estimate x 1.2' : 'fallback', preview: kp.p, previewError: kp.err },
    ours: { gasLimit: oursGas, maxFeePerGas: fee, preview: op.p, previewError: op.err, feeClamped: clamped, refused },
    obligation, likeHash: inp.likeHash ?? null, notes,
  };
}

/** Headroom text "R/S = x.x" with bigint maths. */
export const headroom = (reserve: bigint, obligation: bigint): string => (ratio1dp(reserve, obligation) ?? 'n/a');
