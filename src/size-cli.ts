import { parseArgs } from 'node:util';
import { CHALLENGE_SPONSOR } from './chain.js';
import { Rpc } from './rpc.js';
import { computeSize, GWEI, headroom, type SizePlan } from './sizer.js';
import { jsonReplacer, groupWei } from './util.js';
import type { Hex } from './types.js';
import { Usage, isAddr, isHex, rpcLabel } from './common.js';

const gwei = (w: bigint): string => `${w / GWEI}.${(w % GWEI).toString().padStart(9, '0').replace(/0+$/, '') || '0'}`;

export function renderSize(p: SizePlan, sponsor: Hex): string[] {
  const line = (name: string, g: bigint, f: bigint, pv: SizePlan['kitDefault']['preview'], err: string | null): string =>
    `${name.padEnd(13)} gasLimit ${g} x maxFee ${groupWei(f)} wei (${gwei(f)} gwei) = reserve ${groupWei(g * f)} wei` +
    (pv ? `   sponsor checkPayment: ${pv.decision}, reserves ${groupWei(pv.reserveWei)} wei` : err ? `   checkPayment error: ${err}` : '');
  const out = [line('kit-default', p.kitDefault.gasLimit, p.kitDefault.maxFeePerGas, p.kitDefault.preview, p.kitDefault.previewError)];
  if (p.minGas === null) {
    out.push('settleprove   (no plan: the call fails with payer even at the sponsor gas cap)');
  } else {
    out.push(line('settleprove', p.ours.gasLimit, p.ours.maxFeePerGas, p.ours.preview, p.ours.previewError));
    const r1 = p.kitDefault.preview?.reserveWei ?? p.kitDefault.gasLimit * p.kitDefault.maxFeePerGas;
    const r2 = p.ours.preview?.reserveWei ?? p.ours.gasLimit * p.ours.maxFeePerGas;
    const s = p.obligation;
    const sTxt = s ? `${groupWei(s.wei)} wei (${s.gasUsed} gas x ${groupWei(s.price)} wei, source: ${s.source})` : 'unknown';
    out.push(`predicted reservation falls from ${groupWei(r1)} to ${groupWei(r2)} wei; the call's fee obligation is measured separately: ${sTxt}`);
    if (s) out.push(`headroom R1/S = ${headroom(r1, s.wei)}x, R2/S = ${headroom(r2, s.wei)}x`);
    const room = p.baseFeeWei > 0n ? `${(p.ours.maxFeePerGas * 10n / p.baseFeeWei) / 10n}.${(p.ours.maxFeePerGas * 10n / p.baseFeeWei) % 10n}x` : 'n/a';
    out.push(`base fee ${groupWei(p.baseFeeWei)} wei (${gwei(p.baseFeeWei)} gwei) at block ${p.block}, fee cap headroom ${room}, maxGasPriceOf ${gwei(p.maxGasPriceWei)} gwei${p.ours.feeClamped ? ' (fee clamped to it)' : ''}`);
    if (p.ours.refused) out.push(`REFUSED: ${p.ours.refused}`);
  }
  out.push(...p.notes.map((n) => `note: ${n}`));
  out.push(`sponsor ${sponsor}; nothing was sent`);
  return out;
}

export async function cmdSize(argv: string[]): Promise<number> {
  const { values: v } = parseArgs({
    args: argv,
    options: {
      sponsor: { type: 'string' }, sender: { type: 'string' }, target: { type: 'string' }, data: { type: 'string' }, value: { type: 'string' },
      margin: { type: 'string' }, k: { type: 'string' }, 'min-fee-gwei': { type: 'string' }, 'gas-floor': { type: 'string' }, like: { type: 'string' },
      rpc: { type: 'string' }, ci: { type: 'boolean' },
    },
    strict: true,
  });
  const sponsor = (v.sponsor ?? process.env.PHAROS_SPONSOR ?? CHALLENGE_SPONSOR) as string;
  if (!isAddr(sponsor)) throw new Usage('--sponsor must be a 20-byte hex address');
  if (!v.sender || !isAddr(v.sender)) throw new Usage('--sender must be a 20-byte hex address');
  if (!v.target || !isAddr(v.target)) throw new Usage('--target must be a 20-byte hex address');
  if (!v.data || !isHex(v.data)) throw new Usage('--data must be 0x-prefixed calldata');
  if (v.like !== undefined && !/^0x[0-9a-fA-F]{64}$/.test(v.like)) throw new Usage('--like must be a transaction hash');
  const margin = v.margin !== undefined ? Number(v.margin) : 0.1;
  const k = v.k !== undefined ? Number(v.k) : 2;
  if (!(margin >= 0 && margin <= 5) || !(k >= 1 && k <= 100)) throw new Usage('--margin must be in [0,5] and --k in [1,100]');
  const rpc = new Rpc({ url: v.rpc ?? process.env.PHAROS_RPC_URL });
  const plan = await computeSize(rpc, {
    sponsor, sender: v.sender, target: v.target, data: v.data, value: v.value ? BigInt(v.value) : 0n, margin, k,
    minFeeWei: v['min-fee-gwei'] ? BigInt(Math.round(Number(v['min-fee-gwei']) * 1e9)) : GWEI,
    gasFloor: v['gas-floor'] ? BigInt(v['gas-floor']) : undefined,
    likeHash: v.like as Hex | undefined,
  });
  if (v.ci) process.stdout.write(JSON.stringify({ kind: 'size', sponsor, ...plan }, jsonReplacer) + '\n');
  else {
    process.stderr.write(`settleprove size  sponsor ${sponsor.slice(0, 6)}...${sponsor.slice(-4)}  rpc ${rpcLabel(v.rpc ?? process.env.PHAROS_RPC_URL)}  LIVE ${rpc.stats.liveRequests} requests\n`);
    process.stdout.write(renderSize(plan, sponsor).join('\n') + '\n');
  }
  return plan.minGas === null || plan.ours.refused ? 1 : 0;
}
