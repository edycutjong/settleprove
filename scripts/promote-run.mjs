#!/usr/bin/env node
// Copies an accepted run (default: the run named in runs/send-ledger.json) from runs/ to evidence/.
// usage: npm run promote-run [-- <runs/dir>]
import { createHash } from 'node:crypto';
import { cpSync, existsSync, mkdirSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';

const ledgerPath = 'runs/send-ledger.json';
if (!existsSync(ledgerPath)) { console.error('promote-run: runs/send-ledger.json not found (nothing to promote)'); process.exit(2); }
const ledger = JSON.parse(readFileSync(ledgerPath, 'utf8'));
const dir = process.argv[2] ?? ledger.runDir;
if (!existsSync(join(dir, 'plan.json'))) { console.error(`promote-run: ${dir}/plan.json missing`); process.exit(2); }
if (dir !== ledger.runDir) { console.error(`promote-run: ${dir} is not the run recorded in runs/send-ledger.json (${ledger.runDir})`); process.exit(2); }
if (createHash('sha256').update(readFileSync(join(dir, 'plan.json'))).digest('hex') !== ledger.planSha256) { console.error('promote-run: plan.json does not match the ledger sha256 (not frozen / edited)'); process.exit(2); }
mkdirSync('evidence', { recursive: true });
rmSync('evidence/tx', { recursive: true, force: true });
rmSync('evidence/snapshots/pre.json', { force: true });
rmSync('evidence/snapshots/post.json', { force: true });
for (const f of ['plan.json', 'range.json', 'observations.json']) if (existsSync(join(dir, f))) cpSync(join(dir, f), join('evidence', f));
cpSync(join(dir, 'snapshots'), 'evidence/snapshots', { recursive: true });
cpSync(join(dir, 'tx'), 'evidence/tx', { recursive: true });
cpSync(ledgerPath, 'evidence/send-ledger.json');
console.log(`promote-run: ${dir} -> evidence/ (plan.json sha256 recorded in evidence/send-ledger.json: ${ledger.planSha256})`);
