#!/usr/bin/env node
/**
 * settleprove CLI. Exit codes: 0 clean / plan OK, 1 a finding (UNEXPLAINED block, budget-book row, verify mismatch),
 * 2 usage / environment / RPC / cache-miss error. Reads process env only (never a .env file).
 */
import { parseArgs } from 'node:util';
import { writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { CHALLENGE_SPONSOR, Chain, REGISTRY_DEFAULT } from './chain.js';
import { runAudit } from './engine.js';
import { pairLine, renderTxAudit, reservationPair, runTxAudit, txJsonl, wrap } from './txmode.js';
import { Rpc } from './rpc.js';
import { Usage, isAddr, rpcLabel } from './common.js';
import { blockLine, budgetLines, footer, header, jsonl, layout, ledgerHeader, rowLine } from './report.js';
import type { Hex } from './types.js';
import { sameAddr } from './util.js';

const HELP = `settleprove - read-only fee-attribution reconciler for Pharos type-0x53 sponsored transactions

usage:
  settleprove audit --from-block N --to-block M [--sponsor 0x..] [--sender 0x..] [--cache-dir D | --replay D]
                    [--jsonl FILE] [--ci] [--no-color] [--strict (also exit 1 on doc-vs-chain rows)] [--footer-only]
  settleprove audit --tx 0xHASH [0xHASH ...] [--sponsor 0x..] [--cache-dir D | --replay D] [--ci] [--jsonl FILE]
                    reviewer mode: who paid, how much quota was debited and why, for each hash
  settleprove audit --blocks N,M,...   read exactly these blocks (e.g. to see declines outside activity blocks)
  settleprove size  --sender 0x.. --target 0x.. --data 0x.. [--sponsor 0x..] [--margin 0.10] [--k 2] [--ci]
  settleprove prove [--ci]            dry-run plan + reviewer preflight (read-only, needs PHAROS_ADDR_A/B only)
  settleprove prove --verify DIR [--replay CACHE]   re-read and re-classify every recorded boundary tx (read-only, keyless)
  settleprove prove --proof DIR [--replay CACHE] [--out FILE]   render SUBMISSION_PROOF.md from an accepted run (read-only)

env: PHAROS_RPC_URL (default public Atlantic endpoint), PHAROS_SPONSOR (default ChallengeSponsor),
     PHAROS_ADDR_A / PHAROS_ADDR_B / PHAROS_ADDR_C (prove), PHAROS_REFERENCE_APP.
exit: 0 clean | 1 finding | 2 usage, RPC or replay-cache error`;


function useColor(noColor: boolean | undefined): boolean {
  return !noColor && !process.env.NO_COLOR && process.stdout.isTTY === true;
}

async function cmdAudit(argv: string[]): Promise<number> {
  const { values: v, positionals } = parseArgs({
    args: argv,
    options: {
      sponsor: { type: 'string' }, 'from-block': { type: 'string' }, 'to-block': { type: 'string' }, tx: { type: 'string', multiple: true },
      sender: { type: 'string' }, rpc: { type: 'string' }, 'cache-dir': { type: 'string' }, replay: { type: 'string' }, jsonl: { type: 'string' },
      ci: { type: 'boolean' }, 'no-color': { type: 'boolean' }, strict: { type: 'boolean' }, 'footer-only': { type: 'boolean' },
      registry: { type: 'string' }, concurrency: { type: 'string' }, blocks: { type: 'string' },
    },
    strict: true,
    allowPositionals: true,
  });
  const sponsorIn = (v.sponsor ?? process.env.PHAROS_SPONSOR ?? CHALLENGE_SPONSOR) as string;
  if (!isAddr(sponsorIn)) throw new Usage('--sponsor must be a 20-byte hex address');
  const registryIn = (v.registry ?? REGISTRY_DEFAULT) as string;
  if (!isAddr(registryIn)) throw new Usage('--registry must be a 20-byte hex address');
  // the known addresses are always requested in one spelling, so any casing of them hits the committed replay cache
  const sponsor = sameAddr(sponsorIn, CHALLENGE_SPONSOR) ? CHALLENGE_SPONSOR : sponsorIn;
  const registry = sameAddr(registryIn, REGISTRY_DEFAULT) ? REGISTRY_DEFAULT : registryIn;
  if (positionals.length && !v.tx?.length) throw new Usage(`unexpected argument "${positionals[0]}" (hashes go after --tx)`);
  if (v.tx?.length) return await cmdAuditTx(v, [...v.tx, ...positionals], sponsor, registry);
  if (v.sender !== undefined && !isAddr(v.sender)) throw new Usage('--sender must be a 20-byte hex address');
  if (v.replay && v.rpc) throw new Usage('--replay answers only from the cache; --rpc makes no sense with it');
  const replay = v.replay !== undefined;
  const rpcUrl = v.rpc ?? process.env.PHAROS_RPC_URL;
  const rpc = new Rpc({ url: rpcUrl, cacheDir: v.replay ?? v['cache-dir'], replay });

  let from: number | undefined;
  let to: number | undefined;
  let blocks: number[] | undefined;
  if (v.blocks) blocks = v.blocks.split(',').map((x) => parseBlock(x, '--blocks'));
  else {
    if (v['from-block'] === undefined || v['to-block'] === undefined) throw new Usage('audit needs --from-block and --to-block');
    from = parseBlock(v['from-block'], '--from-block');
    if (v['to-block'] === 'head') {
      if (replay) throw new Usage('--to-block head cannot be replayed: pass the number');
      to = Number(BigInt(await rpc.call<string>('eth_blockNumber', [], { unpinned: true })));
    } else to = parseBlock(v['to-block'], '--to-block');
    if (to < from) throw new Usage('--to-block is below --from-block');
  }
  const chain = new Chain(rpc);
  const concurrency = v.concurrency !== undefined ? Number(v.concurrency) : 4;
  if (!Number.isInteger(concurrency) || concurrency < 1 || concurrency > 32) throw new Usage('--concurrency must be an integer from 1 to 32');
  const showProgress = !v.ci && process.stderr.isTTY === true;
  const res = await runAudit({
    chain, sponsor, registry, from, to, blocks, sender: v.sender as Hex | undefined, concurrency,
    onProgress: showProgress ? (d, t) => process.stderr.write(`\rreading blocks ${d}/${t}  `) : undefined,
  });
  if (showProgress) process.stderr.write('\r' + ' '.repeat(40) + '\r');

  if (res.misses.length > 0) {
    const label = replay ? 'replay cache miss (fails closed, no live fallback)' : 'incomplete read';
    process.stderr.write(`settleprove: ${label}: ${res.misses.length} item(s) missing, first per block listed\n`);
    for (const m of res.misses.slice(0, 50)) process.stderr.write(`  - ${m.what}\n`);
    if (res.misses.length > 50) process.stderr.write(`  ... and ${res.misses.length - 50} more\n`);
    if (replay) process.stderr.write('re-record with: audit --cache-dir <dir> over the same range (live), then --replay <dir>\n');
    return 2;
  }

  const s = res.summary;
  // an empty range reconciled nothing: say so ([].every() is true, so this check comes first)
  const basis = res.blocks.length === 0 ? 'NO_ACTIVITY (no QuotaReserved from this sponsor in the range)'
    : res.blocks.every((b) => b.basis === 'SETTLEMENT_RECONCILED') ? 'SETTLEMENT_RECONCILED'
    : res.blocks.some((b) => b.basis === 'SETTLEMENT_RECONCILED') ? 'MIXED (see block lines)'
    : res.blocks.every((b) => b.basis === 'UNOBSERVABLE') ? 'UNOBSERVABLE' : 'RECEIPT_ONLY';
  const lines = jsonl(res.rows, res.blocks, s);
  if (v.jsonl) writeFileSync(v.jsonl, lines.join('\n') + '\n');
  if (!v.ci) process.stderr.write(header({ sponsor, from: s.from, to: s.to, basis, rpcHost: rpcLabel(rpcUrl), live: rpc.stats.liveRequests, hits: rpc.stats.cacheHits, replay }) + '\n');
  if (v.ci) {
    process.stdout.write(lines.join('\n') + '\n');
  } else {
    const st = { color: useColor(v['no-color']) };
    const out: string[] = [];
    if (!v['footer-only']) {
      const lay = layout(res.rows);
      out.push(ledgerHeader(st, lay));
      const byBlock = new Map<number, typeof res.rows>();
      for (const r of res.rows) byBlock.set(r.block, [...(byBlock.get(r.block) ?? []), r]);
      for (const b of res.blocks) {
        for (const r of byBlock.get(b.block) ?? []) out.push(rowLine(r, st, lay));
        out.push(blockLine(b, st), ...budgetLines(b, st));
      }
      out.push('');
    }
    out.push(...footer(s, st));
    process.stdout.write(out.join('\n') + '\n');
  }
  // a budget mismatch next to a sponsor admin call is still a finding (it may be the admin's change; `audit --tx` agrees)
  if (s.discrepancies.unexplainedBlocks > 0 || s.discrepancies.budgetRows > 0 || s.adminBlockBudgetRows > 0) return 1;
  // exit 0 means the clean statement holds: any blocker (NOT_RECONCILABLE, unreadable vault or budget, UNRESOLVED row)
  // is a finding; only an empty range (NO_ACTIVITY, nothing claimed) exits 0 without it
  if (res.blocks.length > 0 && !s.cleanStatement) return 1;
  if (v.strict && s.discrepancies.docVsChainRows > 0) return 1;
  return 0;
}

async function cmdAuditTx(v: { sponsor?: string; rpc?: string; 'cache-dir'?: string; replay?: string; jsonl?: string; ci?: boolean; strict?: boolean; 'from-block'?: string; 'to-block'?: string; blocks?: string; sender?: string }, raw: string[], sponsor: string, registry: string): Promise<number> {
  const hashes = raw.flatMap((x) => x.split(/[\s,]+/)).map((x) => x.trim()).filter(Boolean);
  for (const h of hashes) if (!/^0x[0-9a-fA-F]{64}$/.test(h)) throw new Usage(`--tx wants 32-byte hex hashes, got "${h}"`);
  if (v['from-block'] !== undefined || v['to-block'] !== undefined || v.blocks !== undefined || v.sender !== undefined) throw new Usage('--tx reads the blocks of the given hashes: it takes no --from-block/--to-block/--blocks/--sender');
  if (v.replay && v.rpc) throw new Usage('--replay answers only from the cache; --rpc makes no sense with it');
  const replay = v.replay !== undefined;
  const rpcUrl = v.rpc ?? process.env.PHAROS_RPC_URL;
  const rpc = new Rpc({ url: rpcUrl, cacheDir: v.replay ?? v['cache-dir'], replay });
  // an explicit --sponsor / PHAROS_SPONSOR wins; otherwise a 0x53 tx names its own sponsor in its payer field
  const explicit = v.sponsor ?? process.env.PHAROS_SPONSOR;
  const res = await runTxAudit({ rpc, hashes: [...new Set(hashes.map((h) => h.toLowerCase() as Hex))], sponsor: explicit as Hex | undefined, registry: registry as Hex, defaultSponsor: sponsor as Hex });
  if (res.misses.length > 0) {
    process.stderr.write(`settleprove: ${replay ? 'replay cache miss (fails closed, no live fallback)' : 'incomplete read'}: ${res.misses.length} item(s) missing\n`);
    for (const m of res.misses.slice(0, 50)) process.stderr.write(`  - ${m}\n`);
    if (replay) process.stderr.write('re-record with: audit --tx <hashes> --cache-dir <dir> (live), then --replay <dir>\n');
    return 2;
  }
  const lines = res.audits.map(txJsonl);
  if (v.jsonl) writeFileSync(v.jsonl, lines.join('\n') + '\n');
  if (!v.ci) process.stderr.write(`settleprove audit --tx  ${res.audits.length} tx  rpc ${replay ? 'none (replay)' : rpcLabel(rpcUrl)}  ${replay ? `REPLAY ${rpc.stats.cacheHits} cache hits` : `LIVE ${rpc.stats.liveRequests} requests (${rpc.stats.cacheHits} cache hits)`}\n`);
  if (v.ci) process.stdout.write(lines.join('\n') + '\n');
  else {
    const out: string[] = [];
    for (const a of res.audits) out.push(...renderTxAudit(a));
    const bad = res.audits.filter((a) => !a.clean);
    const pair = reservationPair(res.audits);
    if (pair) out.push('reservation vs settlement', ...wrap(pairLine(pair), 2), '');
    out.push(`audit --tx: ${res.audits.length} tx, ${res.audits.length - bad.length} attributed with no findings, ${bad.length} with findings`);
    process.stdout.write(out.join('\n') + '\n');
  }
  if (res.audits.some((a) => a.state === 'UNREADABLE' || a.state === 'NOT_FOUND' || a.state === 'PENDING')) return 2;
  if (res.audits.some((a) => !a.clean)) return 1;
  return 0;
}

function parseBlock(x: string, flag: string): number {
  if (!/^\d+$/.test(x.trim())) throw new Usage(`${flag} must be a decimal block number`);
  const n = Number(x.trim());
  if (!Number.isSafeInteger(n)) throw new Usage(`${flag} is out of range`);
  return n;
}

async function main(argv: string[]): Promise<number> {
  const [cmd, ...rest] = argv;
  if (cmd === undefined) { console.error(HELP); return 2; }
  if (cmd === '--help' || cmd === '-h') { console.log(HELP); return 0; }
  if (cmd === '--version' || cmd === '-v') { console.log((createRequire(import.meta.url)('../package.json') as { version: string }).version); return 0; }
  try {
    if (cmd === 'audit') return await cmdAudit(rest);
    if (cmd === 'size') return await (await import('./size-cli.js')).cmdSize(rest);
    if (cmd === 'prove') return await (await import('./prove/cli.js')).cmdProve(rest);
  } catch (e) {
    if (e instanceof Usage || (e as { code?: string }).code?.startsWith('ERR_PARSE_ARGS')) {
      console.error(`settleprove ${cmd}: ${(e as Error).message}`);
      return 2;
    }
    console.error(`settleprove ${cmd}: ${(e as Error).message}`);
    return 2;
  }
  console.error(`settleprove: unknown command "${cmd}"\n${HELP}`);
  return 2;
}

process.exitCode = await main(process.argv.slice(2));
