#!/usr/bin/env node
/**
 * settleprove CLI. Exit codes: 0 clean / plan OK, 1 a finding (UNEXPLAINED block, budget-book row, verify mismatch),
 * 2 usage / environment / RPC / cache-miss error. Reads process env only (never a .env file).
 */
import { parseArgs } from 'node:util';
import { writeFileSync } from 'node:fs';
import { CHALLENGE_SPONSOR, Chain, REGISTRY_DEFAULT } from './chain.js';
import { runAudit } from './engine.js';
import { DEFAULT_RPC_URL, Rpc, hexQty } from './rpc.js';
import { blockLine, budgetLines, footer, header, jsonl, layout, ledgerHeader, rowLine } from './report.js';
import type { Hex } from './types.js';

const HELP = `settleprove - read-only fee-attribution reconciler for Pharos type-0x53 sponsored transactions

usage:
  settleprove audit --from-block N --to-block M [--sponsor 0x..] [--sender 0x..] [--cache-dir D | --replay D]
                    [--jsonl FILE] [--ci] [--no-color] [--strict] [--footer-only]
  settleprove size  --sender 0x.. --target 0x.. --data 0x.. [--sponsor 0x..] [--margin 0.10] [--k 2] [--ci]
  settleprove prove [--ci]            dry-run plan + reviewer preflight (read-only, needs PHAROS_ADDR_A/B only)

env: PHAROS_RPC_URL (default public Atlantic endpoint), PHAROS_SPONSOR (default ChallengeSponsor),
     PHAROS_ADDR_A / PHAROS_ADDR_B / PHAROS_ADDR_C (prove), PHAROS_REFERENCE_APP.
exit: 0 clean | 1 finding | 2 usage, RPC or replay-cache error`;

const isAddr = (s: string): s is Hex => /^0x[0-9a-fA-F]{40}$/.test(s);
const isHex = (s: string): s is Hex => /^0x([0-9a-fA-F]{2})*$/.test(s);

export function rpcLabel(url: string | undefined): string {
  if (!url || url === DEFAULT_RPC_URL) return new URL(DEFAULT_RPC_URL).host;
  return '<custom>';
}

function useColor(noColor: boolean | undefined): boolean {
  return !noColor && !process.env.NO_COLOR && process.stdout.isTTY === true;
}

async function cmdAudit(argv: string[]): Promise<number> {
  const { values: v } = parseArgs({
    args: argv,
    options: {
      sponsor: { type: 'string' }, 'from-block': { type: 'string' }, 'to-block': { type: 'string' }, tx: { type: 'string', multiple: true },
      sender: { type: 'string' }, rpc: { type: 'string' }, 'cache-dir': { type: 'string' }, replay: { type: 'string' }, jsonl: { type: 'string' },
      ci: { type: 'boolean' }, 'no-color': { type: 'boolean' }, strict: { type: 'boolean' }, 'footer-only': { type: 'boolean' },
      registry: { type: 'string' }, concurrency: { type: 'string' }, blocks: { type: 'string' },
    },
    strict: true,
  });
  const sponsor = (v.sponsor ?? process.env.PHAROS_SPONSOR ?? CHALLENGE_SPONSOR) as string;
  if (!isAddr(sponsor)) throw new Usage('--sponsor must be a 20-byte hex address');
  const registry = (v.registry ?? REGISTRY_DEFAULT) as string;
  if (!isAddr(registry)) throw new Usage('--registry must be a 20-byte hex address');
  if (v.tx?.length) throw new Usage('audit --tx (reviewer mode) is not built yet: use --from-block/--to-block');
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
  const concurrency = v.concurrency ? Number(v.concurrency) : 4;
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
  const basis = res.blocks.every((b) => b.basis === 'SETTLEMENT_RECONCILED') ? 'SETTLEMENT_RECONCILED'
    : res.blocks.some((b) => b.basis === 'SETTLEMENT_RECONCILED') ? 'MIXED (see block lines)' : res.blocks.length === 0 ? 'SETTLEMENT_RECONCILED' : 'RECEIPT_ONLY';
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
  if (s.discrepancies.unexplainedBlocks > 0 || s.discrepancies.budgetRows > 0) return 1;
  if (v.strict && s.discrepancies.docVsChainRows > 0) return 1;
  return 0;
}

function parseBlock(x: string, flag: string): number {
  if (!/^\d+$/.test(x.trim())) throw new Usage(`${flag} must be a decimal block number`);
  return Number(x.trim());
}

class Usage extends Error {}

async function main(argv: string[]): Promise<number> {
  const [cmd, ...rest] = argv;
  if (cmd === undefined) { console.error(HELP); return 2; }
  if (cmd === '--help' || cmd === '-h') { console.log(HELP); return 0; }
  if (cmd === '--version' || cmd === '-v') { console.log('0.1.0'); return 0; }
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

export { Usage, isAddr, isHex, hexQty };
process.exitCode = await main(process.argv.slice(2));
