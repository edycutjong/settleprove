#!/usr/bin/env node
// Records, as raw JSON-RPC request/response pairs, the public-endpoint limits the docs rely on (read-only, 6 requests):
//   eth_getLogs over exactly 1,000 and 1,001 blocks, debug_traceTransaction / debug_traceBlockByNumber, and state reads
//   at block 33,000,000 (eth_call lockedBalanceOf and eth_getBalance).  usage: node scripts/rpc-limits.mjs > evidence/rpc-limits.json
const RPC = process.env.PHAROS_RPC_URL ?? 'https://atlantic.dplabs-internal.com';
const SPONSOR = '0xfa219F1493D5ee63cEbC266327E40F0A299D431B';
const REGISTRY = '0x6971878d08a820dcd2ac83a879752788ade4f6c5';
const T0 = '0xa4075c6a1f2d0089d44d5c71cbe90d308795e9d721eab625da415cdb76341185';
const hex = (n) => `0x${n.toString(16)}`;
const call = async (method, params) => {
  const body = { jsonrpc: '2.0', id: 1, method, params };
  const res = await fetch(RPC, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  const j = await res.json();
  return { request: { method, params }, response: j.error ? { error: j.error } : { result: typeof j.result === 'string' && j.result.length > 200 ? `${j.result.slice(0, 66)}...(${j.result.length} chars)` : Array.isArray(j.result) ? `array(${j.result.length})` : j.result } };
};
const from = 34256218;
import { keccak256, toHex } from 'viem';
const sel = keccak256(toHex('lockedBalanceOf(address)')).slice(0, 10);
const data = `${sel}${SPONSOR.slice(2).toLowerCase().padStart(64, '0')}`;
const topic = keccak256(toHex('QuotaReserved(address,uint64,uint256,uint256)'));
const out = [];
out.push({ tag: 'getLogs-1000-blocks', ...(await call('eth_getLogs', [{ fromBlock: hex(from), toBlock: hex(from + 999), address: SPONSOR, topics: [topic] }])) });
out.push({ tag: 'getLogs-1001-blocks', ...(await call('eth_getLogs', [{ fromBlock: hex(from), toBlock: hex(from + 1000), address: SPONSOR, topics: [topic] }])) });
out.push({ tag: 'debug_traceTransaction', ...(await call('debug_traceTransaction', [T0, {}])) });
out.push({ tag: 'debug_traceBlockByNumber', ...(await call('debug_traceBlockByNumber', [hex(34483699), {}])) });
out.push({ tag: 'eth_call-at-33000000', ...(await call('eth_call', [{ to: REGISTRY, data }, hex(33000000)])) });
out.push({ tag: 'eth_getBalance-at-33000000', ...(await call('eth_getBalance', [SPONSOR, hex(33000000)])) });
console.log(JSON.stringify({ generatedBy: 'scripts/rpc-limits.mjs', rpc: new URL(RPC).host, results: out }, null, 2));
