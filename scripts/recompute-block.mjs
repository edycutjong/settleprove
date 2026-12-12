#!/usr/bin/env node
// Independent recomputation of one or more blocks' vault reconciliation: raw JSON-RPC + bigint arithmetic.
// Imports NOTHING from src/ (only viem's keccak to derive selectors/topics from signatures). A disagreement with the
// engine means one of the two implementations is wrong; an UNEXPLAINED block is headlined only after this agrees.
//
//   node scripts/recompute-block.mjs --blocks 34256492,34256368 [--sponsor 0x..] [--registry 0x..] [--rpc URL] [--compare evidence/audit-pinned-window.jsonl]
import { readFileSync } from 'node:fs';
import { keccak256, toHex } from 'viem';

const args = Object.fromEntries(process.argv.slice(2).reduce((a, x, i, all) => (x.startsWith('--') ? [...a, [x.slice(2), all[i + 1]]] : a), []));
const RPC = args.rpc ?? process.env.PHAROS_RPC_URL ?? 'https://atlantic.dplabs-internal.com';
const SPONSOR = (args.sponsor ?? '0xfa219F1493D5ee63cEbC266327E40F0A299D431B').toLowerCase();
const REGISTRY = (args.registry ?? '0x6971878d08a820dcd2ac83a879752788ade4f6c5').toLowerCase();
const sel = (s) => keccak256(toHex(s)).slice(0, 10);
const QR_TOPIC = keccak256(toHex('QuotaReserved(address,uint64,uint256,uint256)'));
const NOT_WRITE = new Set([sel('willPay((uint256,address,uint64,uint64,uint256,uint256,(address,uint256,bytes)[],bytes))'), sel('checkPayment((uint256,address,uint64,uint64,uint256,uint256,(address,uint256,bytes)[],bytes))')]);
const LOCKED = sel('lockedBalanceOf(address)');

let id = 0;
async function rpc(method, params) {
  for (let attempt = 0; attempt < 6; attempt++) {
    const res = await fetch(RPC, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: ++id, method, params }) });
    if (res.status === 429) { await new Promise((r) => setTimeout(r, 2000 * 2 ** attempt)); continue; }
    const j = await res.json();
    if (j.error) throw new Error(`${method}: ${j.error.message}`);
    return j.result;
  }
  throw new Error(`${method}: rate limited`);
}
const hex = (n) => '0x' + BigInt(n).toString(16);
const locked = async (b) => BigInt(await rpc('eth_call', [{ to: REGISTRY, data: LOCKED + SPONSOR.slice(2).padStart(64, '0') }, hex(b)]));

async function recompute(n) {
  const block = await rpc('eth_getBlockByNumber', [hex(n), true]);
  let receipts = await rpc('eth_getBlockReceipts', [hex(n)]).catch(() => null);
  if (!receipts || receipts.length !== block.transactions.length) receipts = await Promise.all(block.transactions.map((t) => rpc('eth_getTransactionReceipt', [t.hash])));
  const byHash = new Map(receipts.map((r) => [r.transactionHash.toLowerCase(), r]));
  let owed = 0n;
  const writes = [];
  const others = [];
  for (const t of block.transactions) {
    const r = byHash.get(t.hash.toLowerCase());
    const qr = r.logs.filter((l) => l.address.toLowerCase() === SPONSOR && l.topics[0] === QR_TOPIC);
    const mine = qr.some((l) => BigInt(l.topics[1]) === BigInt(t.from) && BigInt(l.topics[2]) === BigInt(t.nonce));
    if (t.type === '0x53' && (t.payer ?? '').toLowerCase() === SPONSOR && mine) owed += BigInt(r.gasUsed) * BigInt(r.effectiveGasPrice);
    const s = t.input.slice(0, 10);
    if ((t.to ?? '').toLowerCase() === REGISTRY) writes.push({ hash: t.hash, selector: s });
    else if ((t.to ?? '').toLowerCase() === SPONSOR && !NOT_WRITE.has(s)) writes.push({ hash: t.hash, selector: s });
    else if (r.logs.some((l) => l.address.toLowerCase() === REGISTRY)) writes.push({ hash: t.hash, selector: s });
    else if (!qr.length) others.push({ hash: t.hash, to: t.to, selector: s });
  }
  const before = await locked(n - 1);
  const after = await locked(n);
  const charged = before - after;
  let verdict;
  if (writes.length) verdict = 'NOT_RECONCILABLE';
  else if (charged === owed) verdict = 'MATCHED';
  else if (owed > before && charged === before) verdict = 'PARTIAL_DEBIT';
  else verdict = 'UNEXPLAINED';
  return { block: n, vaultBefore: before.toString(), vaultAfter: after.toString(), chargedWei: charged.toString(), owedWei: owed.toString(), residualWei: (charged - owed).toString(), verdict, writeCandidates: writes.length, otherTxs: others };
}

const engine = new Map();
if (args.compare) {
  for (const line of readFileSync(args.compare, 'utf8').split('\n')) {
    if (!line.startsWith('{')) continue;
    const o = JSON.parse(line);
    if (o.kind === 'block') engine.set(o.block, o);
  }
}
let disagreements = 0;
for (const b of (args.blocks ?? '').split(',').filter(Boolean).map(Number)) {
  const r = await recompute(b);
  let agree = '';
  if (args.compare) {
    const e = engine.get(b);
    const same = e && e.verdict === r.verdict && e.chargedWei === r.chargedWei && e.owedWei === r.owedWei && e.residualWei === r.residualWei;
    agree = e ? (same ? 'AGREES with the engine' : 'DISAGREES with the engine') : 'engine has no record for this block';
    if (!same) disagreements++;
  }
  console.log(JSON.stringify(r) + (agree ? `  # ${agree}` : ''));
}
process.exitCode = disagreements ? 1 : 0;
