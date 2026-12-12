#!/usr/bin/env node
// Read-only isolation probes for the brief's class A cases the send plan (T0-T6) does not cover
// with a receipt: Account C claiming Account A's identity through payerData, and a gas limit over
// the sponsor's cap. Every row is a `checkPayment` eth_call (a PREVIEW of the sponsor's decision):
// no transaction is signed or sent, no key is read, no quota is touched. A preview is not a
// receipt; the output says so.
//
// usage: node scripts/probe-isolation.mjs [--cache-dir D | --replay D] [--block N] [--out FILE.json]
// env:   PHAROS_ADDR_A, PHAROS_ADDR_B, PHAROS_ADDR_C (public addresses), PHAROS_RPC_URL, PHAROS_SPONSOR,
//        PHAROS_REFERENCE_APP
import { writeFileSync } from 'node:fs';
import { encodeAbiParameters } from 'viem';
import { Rpc, DEFAULT_RPC_URL, hexQty } from '../dist/rpc.js';
import { checkPayment, CHAIN_ID, GWEI } from '../dist/sizer.js';
import { runData, REFERENCE_APP_DEFAULT } from '../dist/prove/plan.js';
import { SELECTORS } from '../dist/abi.js';

const args = process.argv.slice(2);
const flag = (n) => { const i = args.indexOf(n); return i >= 0 ? args[i + 1] : undefined; };
const need = (k) => { const v = process.env[k]; if (!/^0x[0-9a-fA-F]{40}$/.test(v ?? '')) { console.error(`${k} must be a 0x address`); process.exit(2); } return v; };
const A = need('PHAROS_ADDR_A'); const B = need('PHAROS_ADDR_B'); const C = need('PHAROS_ADDR_C');
const sponsor = process.env.PHAROS_SPONSOR ?? '0xfa219F1493D5ee63cEbC266327E40F0A299D431B';
const target = process.env.PHAROS_REFERENCE_APP ?? REFERENCE_APP_DEFAULT;
const cacheDir = flag('--cache-dir') ?? flag('--replay');
const rpc = new Rpc({ url: process.env.PHAROS_RPC_URL ?? DEFAULT_RPC_URL, cacheDir, replay: args.includes('--replay') });

// pinned block: --block N (needed for --replay), else two blocks behind the live head
const pinned = flag('--block');
const block = pinned ? hexQty(BigInt(pinned)) : hexQty(BigInt(await rpc.call('eth_blockNumber', [], { unpinned: true })) - 2n);
const nonceOf = async (a) => BigInt(await rpc.call('eth_getTransactionCount', [a, block]));
const ctx = (sender, nonce, gasLimit, data = runData(1n), value = 0n, payerData = '0x') => ({
  chainId: CHAIN_ID, sender, nonce, gasLimit, maxFeePerGas: 2n * GWEI, maxPriorityFeePerGas: 0n, calls: [{ to: target, value, data }], payerData,
});
const asPayerData = (victim) => encodeAbiParameters([{ type: 'address' }], [victim]);
const GAS_OK = 37_693n; // the sized T0 limit (evidence/size-T0.txt)

const rows = [];
const probe = async (id, what, c, expected) => {
  const p = await checkPayment(rpc, sponsor, c, block);
  rows.push({ id, what, sender: c.sender, gasLimit: c.gasLimit.toString(), payerData: c.payerData, decision: p.decision, reserveWei: p.reserveWei.toString(), availableWei: p.availableWei.toString(), expected, as_expected: expected === p.decision });
};

const nA = await nonceOf(A); const nB = await nonceOf(B); const nC = await nonceOf(C);
await probe('P0', 'control: B run(1), sized gas, no payerData (the T0 shape)', ctx(B, nB, GAS_OK), 'Approved');
await probe('P1', 'C claims A: sender C, payerData = abi.encode(address A)', ctx(C, nC, GAS_OK, runData(1n), 0n, asPayerData(A)), null);
await probe('P2', 'C plain: sender C, no payerData (C has no budget on this sponsor)', ctx(C, nC, GAS_OK), null);
await probe('P3', 'C claims B: sender C, payerData = abi.encode(address B)', ctx(C, nC, GAS_OK, runData(1n), 0n, asPayerData(B)), null);
await probe('P4', 'A with value 1 (T2 shape)', ctx(A, nA, GAS_OK, runData(1n), 1n), 'NonZeroValue');
await probe('P5', 'A ping() (T5 shape)', ctx(A, nA, GAS_OK, SELECTORS.ping), 'WrongSelector');
// a target other than the one allowed contract (any other contract works: here the sponsor itself)
const c6 = ctx(A, nA, GAS_OK); c6.calls = [{ to: sponsor, value: 0n, data: runData(1n) }];
await probe('P6', 'A run(1) aimed at another contract (the sponsor address) instead of the allowed target', c6, 'WrongTarget');

// gas limit over the cap: bisect the smallest limit the sponsor answers GasLimitTooHigh for
let lo = GAS_OK; let hi = 10_000_000n;
const dec = async (g) => (await checkPayment(rpc, sponsor, ctx(A, nA, g), block)).decision;
const hiDec = await dec(hi);
let cap = null;
const getterCap = BigInt(await rpc.call('eth_call', [{ to: sponsor, data: SELECTORS.maxGasLimitPerTx }, block]));
if (hiDec === 'GasLimitTooHigh') {
  while (hi - lo > 1n) { const mid = (lo + hi) / 2n; if ((await dec(mid)) === 'GasLimitTooHigh') hi = mid; else lo = mid; }
  cap = { sponsorGetterMaxGasLimitPerTx: getterCap.toString(), largestNotTooHigh: lo.toString(), smallestGasLimitTooHigh: hi.toString() };
  await probe('P7', `A gas limit ${hi} (smallest the sponsor calls too high)`, ctx(A, nA, hi), 'GasLimitTooHigh');
  await probe('P8', `A gas limit ${lo} (largest not too high)`, ctx(A, nA, lo), null);
} else {
  rows.push({ id: 'P7', what: 'A gas limit 10,000,000', decision: hiDec, note: 'the sponsor did not answer GasLimitTooHigh at 10,000,000: no cap observable by this probe (UNOBSERVABLE)' });
}

const out = { kind: 'read-only checkPayment previews (eth_call); no transaction signed or sent', block: Number(BigInt(block)), sponsor, target, accounts: { A, B, C }, cap, rows };
const outFile = flag('--out');
if (outFile) writeFileSync(outFile, JSON.stringify(out, null, 2) + '\n');
console.log(`probe-isolation: read-only previews at block ${BigInt(block)} (a preview is not a receipt)`);
for (const r of rows) console.log(`${r.id}  ${String(r.decision).padEnd(18)} ${r.what}${r.expected !== undefined && r.expected !== null ? (r.as_expected ? '' : '  [UNEXPECTED vs ' + r.expected + ']') : ''}`);
if (cap) console.log(`gas cap: maxGasLimitPerTx() = ${cap.sponsorGetterMaxGasLimitPerTx}; ${cap.largestNotTooHigh} is not too high, ${cap.smallestGasLimitTooHigh} is`);
