#!/usr/bin/env node
// Copies an accepted run (default: the run named in runs/send-ledger.json) from runs/ to evidence/.
// usage: npm run promote-run [-- <runs/dir>]
import { cpSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const ledgerPath = 'runs/send-ledger.json';
if (!existsSync(ledgerPath)) { console.error('promote-run: runs/send-ledger.json not found (nothing to promote)'); process.exit(2); }
const ledger = JSON.parse(readFileSync(ledgerPath, 'utf8'));
const dir = process.argv[2] ?? ledger.runDir;
if (!existsSync(join(dir, 'plan.json'))) { console.error(`promote-run: ${dir}/plan.json missing`); process.exit(2); }
mkdirSync('evidence', { recursive: true });
for (const f of ['plan.json', 'range.json', 'observations.json']) if (existsSync(join(dir, f))) cpSync(join(dir, f), join('evidence', f));
cpSync(join(dir, 'snapshots'), 'evidence/snapshots', { recursive: true });
cpSync(join(dir, 'tx'), 'evidence/tx', { recursive: true });
cpSync(ledgerPath, 'evidence/send-ledger.json');
console.log(`promote-run: ${dir} -> evidence/ (plan.json sha256 recorded in evidence/send-ledger.json: ${ledger.planSha256})`);
