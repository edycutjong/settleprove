#!/usr/bin/env node
// Re-captures fixtures/blocks-cache: the raw JSON-RPC responses the offline tests replay (7 real Atlantic blocks, one per
// branch the chain produced). Read-only, no keys. Needs `npm run build`. Pass --dir to write somewhere else and diff:
//   node scripts/capture-fixtures.mjs --dir /tmp/fixtures-recheck
import { spawnSync } from 'node:child_process';
import { existsSync, rmSync } from 'node:fs';

const BLOCKS = [
  [34256368, 'approved, target reverted (status 0, QuotaReserved present)'],
  [34256492, 'approved success, the 15.6x pilot tx 0x62cbe53c'],
  [34277324, 'direct willPay, budget debited, vault delta 0'],
  [34298018, 'direct willPay'],
  [34314875, 'direct willPay'],
  [34449210, 'decline: status 0, no QuotaReserved, sender-paid (0xfa9ebef3)'],
  [34480154, 'approved success on a fresh block (another builder, tight signing)'],
];
const i = process.argv.indexOf('--dir');
const dir = i > 0 ? process.argv[i + 1] : 'fixtures/blocks-cache';
if (existsSync(`${dir}/requests.jsonl`)) rmSync(`${dir}/requests.jsonl`);
for (const [b, why] of BLOCKS) console.error(`${b}  ${why}`);
const r = spawnSync('node', ['dist/cli.js', 'audit', '--blocks', BLOCKS.map(([b]) => b).join(','), '--cache-dir', dir, '--no-color'], { stdio: 'inherit' });
process.exitCode = r.status ?? 2;
