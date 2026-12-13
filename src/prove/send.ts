/**
 * `prove --broadcast` / `--no-send`: signs and sends the frozen boundary plan T0-T6 (build-plan section 2), strictly
 * sequentially, under the caps of `budget.ts`. The ONLY module that reads a private-key variable (PHAROS_KEY_A/B).
 * Keys are never printed, logged or written: only signed raw transactions (signatures, no key material) are kept.
 */
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, readdirSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { privateKeyToAccount } from 'viem/accounts';
import { keccak256 } from 'viem';
import { quotaEvents } from '../classify.js';
import { encodeSigned, signSender, txHash, type Tx53Unsigned } from '../codec53.js';
import { Rpc, RpcError } from '../rpc.js';
import { CHAIN_ID, checkPayment, payerCall, type PaymentContext } from '../sizer.js';
import { SELECTORS } from '../abi.js';
import type { Hex, RpcReceipt } from '../types.js';
import { big, jsonReplacer, pad32 } from '../util.js';
import { CAPS, checkCaps, checkNonceDeltas, type Account, type CapSend, type NonceBaseline } from './budget.js';
import { accountState, callOk, type PlanEnv, type PlanResult, type PlanRow } from './plan.js';

export const SEND_ORDER = ['T0', 'T1', 'T6', 'T2', 'T5', 'T3', 'T4'] as const;
/** a send the RPC rejects with one of these is a sponsor-side (organizer) matter: stop, never re-sign */
export const SYSTEMIC_ERROR = /errcode\s*[:=]?\s*164|WATER_LEVEL|exit pending|GAS_PAYER_AUTH_NULL/i;
const FEE_ERROR = /fee|price|underpriced|max_fee/i;
const ALREADY_KNOWN = /already known|known transaction|nonce too low|already exists/i;

export type SendState = 'signed' | 'sent' | 'included' | 'rejected' | 'not_included' | 'skipped';

export interface LedgerSend {
  id: string;
  account: Account;
  nonce: number | null;
  hash: Hex | null;
  state: SendState;
  gasLimit: string;
  maxFeePerGas: string;
  /** gasLimit x maxFeePerGas, the worst-case reservation / sender-paid amount counted against the caps */
  worstCaseWei: string;
  attempt: number;
  error?: string;
  reason?: string;
  blockNumber?: number;
  status?: 0 | 1;
  observed?: string;
  /** earlier signed attempts of this T-id that the RPC rejected before inclusion (the single fee re-sign) */
  attempts?: { hash: Hex; maxFeePerGas: string; error: string }[];
}

export interface Ledger {
  version: 1;
  planSha256: string;
  sponsor: Hex;
  accounts: { A: Hex; B: Hex };
  runDir: string;
  sends: LedgerSend[];
  blocked?: string;
}

export interface Keys { A: Hex; B: Hex }

export class SendRefused extends Error {}

const sha256 = (s: string | Buffer): string => createHash('sha256').update(s).digest('hex');
const hexq = (n: bigint): string => `0x${n.toString(16)}`;
const ceilDiv = (a: bigint, b: bigint): bigint => (a + b - 1n) / b;

/** Reads PHAROS_KEY_A / PHAROS_KEY_B from the environment and checks each against its PUBLIC address. Never reads C. */
export function loadKeys(env: NodeJS.ProcessEnv, addrs: { A: Hex; B: Hex }): Keys {
  const out: Partial<Keys> = {};
  for (const a of ['A', 'B'] as const) {
    const k = env[`PHAROS_KEY_${a}`];
    if (!k || !/^0x[0-9a-fA-F]{64}$/.test(k)) throw new SendRefused(`PHAROS_KEY_${a} is not set or is not a 32-byte hex private key (the key itself is never printed)`);
    const derived = privateKeyToAccount(k as Hex).address;
    if (derived.toLowerCase() !== addrs[a].toLowerCase()) throw new SendRefused(`PHAROS_KEY_${a} does not control PHAROS_ADDR_${a}: refusing to sign with a wallet outside the A/B pair`);
    out[a] = k as Hex;
  }
  return out as Keys;
}

export interface Signed { raw: Hex; hash: Hex; type: '0x53' | '0x2'; nonce: bigint }

/** Sign one plan row at a nonce / gas / fee. 0x53 uses the independent codec; T6 is a plain EIP-1559 tx. */
export async function signRow(row: PlanRow, p: { nonce: bigint; gasLimit: bigint; maxFeePerGas: bigint; sponsor: Hex; key: Hex }): Promise<Signed> {
  if (row.kind === '0x53') {
    const u: Tx53Unsigned = {
      chainId: CHAIN_ID, nonce: p.nonce, maxPriorityFeePerGas: 0n, maxFeePerGas: p.maxFeePerGas, gasLimit: p.gasLimit,
      to: row.call.to, value: row.call.value, data: row.call.data, accessList: [], payer: p.sponsor, payerData: '0x',
    };
    const t = await signSender(u, p.key);
    return { raw: encodeSigned(t), hash: txHash(t), type: '0x53', nonce: p.nonce };
  }
  const acct = privateKeyToAccount(p.key);
  const raw = await acct.signTransaction({
    type: 'eip1559', chainId: Number(CHAIN_ID), nonce: Number(p.nonce), gas: p.gasLimit, maxFeePerGas: p.maxFeePerGas, maxPriorityFeePerGas: 0n,
    to: row.call.to, value: 0n, data: row.call.data,
  });
  return { raw, hash: keccak256(raw), type: '0x2', nonce: p.nonce };
}

export interface SendOpts {
  rpc: Rpc;
  env: PlanEnv;
  keys: Keys;
  plan: PlanResult;
  /** runs/ directory */
  runsDir: string;
  /** false = `--no-send`: sign and cap-check everything, send nothing, write nothing */
  broadcast: boolean;
  force: boolean;
  log: (s: string) => void;
  sleep?: (ms: number) => Promise<void>;
  now?: () => Date;
}

export interface SendResult { ok: boolean; refused: string[]; ledger: Ledger | null; runDir: string | null; signed: { id: string; hash: Hex; nonce: bigint }[] }

const writeJson = (path: string, v: unknown): void => {
  const tmp = `${path}.tmp`;
  writeFileSync(tmp, JSON.stringify(v, jsonReplacer, 2) + '\n');
  renameSync(tmp, path);
};

/** The earliest `runs/<ts>/snapshots/pre.json` for these two accounts (the chain-derived cap baseline), or null. */
export function earliestBaseline(runsDir: string, a: Hex, b: Hex): { path: string; baseline: NonceBaseline; remaining: { A: bigint; B: bigint } } | null {
  if (!existsSync(runsDir)) return null;
  for (const d of readdirSync(runsDir).sort()) {
    const f = join(runsDir, d, 'snapshots', 'pre.json');
    if (!existsSync(f)) continue;
    const j = JSON.parse(readFileSync(f, 'utf8')) as { accounts: Record<string, { address: string; nonce: number | string; remainingBudgetWei: string }> };
    if (j.accounts.A?.address.toLowerCase() === a.toLowerCase() && j.accounts.B?.address.toLowerCase() === b.toLowerCase()) {
      return {
        path: f,
        baseline: { A: BigInt(j.accounts.A.nonce), B: BigInt(j.accounts.B.nonce), C: j.accounts.C ? BigInt(j.accounts.C.nonce) : null },
        remaining: { A: BigInt(j.accounts.A.remainingBudgetWei), B: BigInt(j.accounts.B.remainingBudgetWei) },
      };
    }
  }
  return null;
}

async function snapshot(rpc: Rpc, env: PlanEnv, label: string): Promise<Record<string, unknown>> {
  const head = Number(big(await rpc.call<string>('eth_blockNumber', [], { unpinned: true })));
  const block = hexq(BigInt(head));
  const accounts: Record<string, unknown> = {};
  for (const [k, a] of [['A', env.A], ['B', env.B], ...(env.C ? [['C', env.C] as const] : [])] as const) {
    const s = await accountState(rpc, a, env.sponsor, block);
    accounts[k] = { address: a, granted: s.granted, remainingBudgetWei: String(s.remaining ?? 0n), balanceWei: String(s.balance), nonce: Number(s.nonce) };
  }
  const locked = await callOk(rpc, { to: '0x6971878d08a820dcd2ac83a879752788ade4f6c5', data: `${SELECTORS.lockedBalanceOf}${pad32(env.sponsor)}` }, block);
  return { label, sponsor: env.sponsor, block: head, accounts, lockedBalanceOfSponsorWei: locked.ok && locked.out ? String(BigInt(locked.out.slice(0, 66))) : null };
}

const sleepDefault = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

export async function runSends(o: SendOpts): Promise<SendResult> {
  const sleep = o.sleep ?? sleepDefault;
  const { rpc, env, plan } = o;
  const refused: string[] = [];
  const say = o.log;
  const signed: SendResult['signed'] = [];

  // ---- preconditions: the dry-run table must be clean
  if (plan.preflight.problems.length) refused.push(...plan.preflight.problems.map((p) => `preflight: ${p}`));
  for (const r of plan.rows) if (!r.predictorOk) refused.push(`${r.id}: dry-run predictor mismatch (${r.predictor})`);
  if (!plan.caps.ok) refused.push(...plan.caps.violations.map((v) => `caps: ${v}`));
  if (refused.length) return { ok: false, refused, ledger: null, runDir: null, signed };

  if (o.broadcast && o.runsDir !== 'runs') return { ok: false, refused: ['--runs-dir is not allowed with --broadcast: the global caps are derived from runs/ in this checkout'], ledger: null, runDir: null, signed };
  const ledgerPath = join(o.runsDir, 'send-ledger.json');
  let ledger: Ledger | null = existsSync(ledgerPath) ? (JSON.parse(readFileSync(ledgerPath, 'utf8')) as Ledger) : null;
  const sameAccounts = !!ledger && ledger.accounts.A.toLowerCase() === env.A.toLowerCase() && ledger.accounts.B.toLowerCase() === env.B.toLowerCase();
  if (o.broadcast && ledger && sameAccounts && !o.force) return { ok: false, refused: [`a send ledger for these accounts already exists (${ledgerPath}); the caps are global. Resume only with --force (sends only T-ids not in the ledger and not on chain)`], ledger, runDir: ledger.runDir, signed };

  const baseline = earliestBaseline(o.runsDir, env.A, env.B);
  const now = (): Date => (o.now ? o.now() : new Date());
  let runDir: string | null = null;
  let frozenSha: string;
  if (o.broadcast) {
    if (ledger && sameAccounts && o.force) {
      if (ledger.blocked) return { ok: false, refused: [`the ledger is BLOCKED (${ledger.blocked}); a human must clear it before any resume`], ledger, runDir: ledger.runDir, signed };
      runDir = ledger.runDir;
      frozenSha = sha256(readFileSync(join(runDir, 'plan.json')));
      if (frozenSha !== ledger.planSha256) return { ok: false, refused: ['frozen plan.json does not match the ledger sha256: refusing to resume'], ledger, runDir, signed };
      const frozenRows = (JSON.parse(readFileSync(join(runDir, 'plan.json'), 'utf8')) as { rows: { id: string; gasLimit: string; maxFeePerGas: string; expect: string; call: { to: string; data: string } }[] }).rows;
      for (const fr of frozenRows) {
        const now = plan.rows.find((r) => r.id === fr.id);
        if (!now || String(now.gasLimit) !== fr.gasLimit || String(now.maxFeePerGas) !== fr.maxFeePerGas || now.expect !== fr.expect || now.call.to.toLowerCase() !== fr.call.to.toLowerCase() || now.call.data.toLowerCase() !== fr.call.data.toLowerCase()) return { ok: false, refused: [`resume refused: the rebuilt plan row ${fr.id} differs from the frozen plan.json (gas, fee, call or expectation)`], ledger, runDir, signed };
      }
    } else {
      runDir = join(o.runsDir, now().toISOString().replace(/[:.]/g, '-'));
      mkdirSync(join(runDir, 'snapshots'), { recursive: true });
      mkdirSync(join(runDir, 'tx'), { recursive: true });
      const pre = await snapshot(rpc, env, 'pre (taken by prove --broadcast before the first send)');
      writeJson(join(runDir, 'snapshots', 'pre.json'), pre);
      const planFile = join(runDir, 'plan.json');
      writeJson(planFile, { kind: 'plan', frozenAt: now().toISOString(), ...plan });
      frozenSha = sha256(readFileSync(planFile));
      ledger = { version: 1, planSha256: frozenSha, sponsor: env.sponsor, accounts: { A: env.A, B: env.B }, runDir, sends: [] };
      mkdirSync(o.runsDir, { recursive: true });
      writeJson(ledgerPath, ledger);
      say(`frozen plan.json sha256 ${frozenSha} (${join(runDir, 'plan.json')})`);
    }
  }
  const base = baseline ?? (runDir ? earliestBaseline(o.runsDir, env.A, env.B) : null);
  const persist = (): void => { if (o.broadcast && ledger) writeJson(ledgerPath, ledger); };
  const book: LedgerSend[] = ledger?.sends ?? [];
  const find = (id: string): LedgerSend | undefined => book.find((s) => s.id === id);
  const consuming = (): LedgerSend[] => book.filter((s) => s.state === 'included' || s.state === 'not_included' || s.state === 'sent' || s.state === 'signed');
  const keyOf = (a: Account): Hex => (a === 'A' ? o.keys.A : o.keys.B);
  const addrOf = (a: Account): Hex => (a === 'A' ? env.A : env.B);

  const rows = new Map(plan.rows.map((r) => [r.id, r]));
  const queue: { id: string; row: PlanRow; gasLimit: bigint; maxFeePerGas: bigint }[] = SEND_ORDER.map((id) => ({ id, row: rows.get(id)!, gasLimit: rows.get(id)!.gasLimit, maxFeePerGas: rows.get(id)!.maxFeePerGas }));
  let stuck: { A: { maxFee: bigint } | null } = { A: null };
  let stop = false;
  const outcomes = new Map<string, { observed: string; receipt: RpcReceipt | null }>();
  const observe = (row: PlanRow, receipt: RpcReceipt): { status: 0 | 1; observed: string } => {
    const status = (big(receipt.status) === 1n ? 1 : 0) as 0 | 1;
    const hasQR = quotaEvents(receipt.logs, env.sponsor).length > 0;
    const observed = row.kind === '0x2' ? (hasQR ? 'RESERVED_WITHOUT_SPONSORED_TX' : 'UNEXPECTED_NO_RESERVATION') : hasQR ? (status === 1 ? 'SPONSORED_OK' : 'APPROVED_TARGET_REVERTED') : 'DECLINED_SENDER_PAID';
    return { status, observed };
  };
  const blockOf = async (receipt: RpcReceipt, hash: Hex): Promise<number> => Number(big(receipt.blockNumber ?? receipt.logs[0]?.blockNumber ?? (await rpc.call<{ blockNumber: string }>('eth_getTransactionByHash', [hash], { unpinned: true })).blockNumber));

  const sendOne = async (q: { id: string; row: PlanRow; gasLimit: bigint; maxFeePerGas: bigint }, display: string, resign = false): Promise<void> => {
    const { row } = q;
    const prev = find(display);
    if (!resign && prev && ['included', 'rejected', 'not_included', 'skipped'].includes(prev.state)) return;
    // a T-id that already has a hash is never signed again (resume resolves it against the chain first)
    if (!resign && prev && prev.hash) { refused.push(`${display}: already has hash ${prev.hash} in the ledger; not signed again`); return; }
    const acct = row.account;
    // the nonce is the chain's confirmed count: a stuck (never included) tx is then replaced in place
    const nonce = big(await rpc.call<string>('eth_getTransactionCount', [addrOf(acct), 'latest'])) + (o.broadcast ? 0n : BigInt(signed.filter((x) => rows.get(x.id.replace("'", ''))?.account === acct).length));
    // ---- global caps, derived from chain state and the ledger
    let maxFee = q.maxFeePerGas;
    if (acct === 'A' && stuck.A && maxFee * 10n < stuck.A.maxFee * 11n) maxFee = ceilDiv(stuck.A.maxFee * 11n, 10n);
    const worst = q.gasLimit * maxFee;
    const reason = (s: string): void => { refused.push(`${display}: ${s}`); const l: LedgerSend = { id: display, account: acct, nonce: null, hash: null, state: 'skipped', gasLimit: String(q.gasLimit), maxFeePerGas: String(maxFee), worstCaseWei: String(worst), attempt: 0, reason: s }; if (!find(display)) book.push(l); persist(); say(`  ${display} SKIPPED: ${s}`); };
    if (maxFee > plan.preflight.maxGasPriceWei) return reason(`maxFeePerGas ${maxFee} exceeds maxGasPriceOf ${plan.preflight.maxGasPriceWei} (skipped, never clamped silently)`);
    const live: CapSend[] = [...consuming().filter((x) => x.id !== display).map((s) => ({ id: s.id, account: s.account, kind: (s.id === 'T6' ? '0x2' : '0x53') as '0x53' | '0x2', expectApproved: s.observed ? s.observed === 'SPONSORED_OK' || s.observed === 'APPROVED_TARGET_REVERTED' : (rows.get(s.id.replace("'", ''))?.expectApproved ?? false), reserveWorstCaseWei: BigInt(s.worstCaseWei) })),
      { id: display, account: acct, kind: row.kind, expectApproved: row.expectApproved, reserveWorstCaseWei: worst }];
    const cr = checkCaps(live);
    if (!cr.ok) return reason(`cap: ${cr.violations.join('; ')}`);
    const readNonce = async (a: Hex): Promise<bigint> => big(await rpc.call<string>('eth_getTransactionCount', [a, 'latest']));
    const nowNonce: NonceBaseline = {
      A: acct === 'A' ? nonce + 1n : await readNonce(env.A),
      B: acct === 'B' ? nonce + 1n : await readNonce(env.B),
      C: env.C ? await readNonce(env.C) : (base?.baseline.C ?? null),
    };
    if (base) {
      const nv = checkNonceDeltas(base.baseline, nowNonce);
      if (nv.length) return reason(`chain-derived cap: ${nv.join('; ')}`);
    }
    const st = await accountState(rpc, addrOf(acct), env.sponsor, 'latest');
    if (row.kind === '0x53') {
      if (st.granted !== true) return reason(`granted(${acct}) is not true`);
      if (st.remaining === null || st.remaining < worst) return reason(`remaining budget ${st.remaining} < reservation ${worst}`);
      if (base) {
        const spent0 = base.remaining[acct as 'A' | 'B'] - st.remaining;
        const spent = spent0 > 0n ? spent0 : 0n;
        const cap = acct === 'A' ? CAPS.reservedWeiA : CAPS.reservedWeiB;
        if (spent + worst > cap) return reason(`budget spent since the baseline snapshot ${spent} + ${worst} > wei cap ${cap}`);
      }
    }
    if (st.balance < (row.kind === '0x2' || row.expect.startsWith('DECLINED') ? worst : 0n)) return reason(`native balance ${st.balance} below the sender-paid worst case ${worst}`);
    // ---- dry-run this exact send right before signing
    const blk = await rpc.call<{ baseFeePerGas?: string }>('eth_getBlockByNumber', ['latest', false]);
    const baseFee = big(blk.baseFeePerGas);
    if (baseFee > maxFee) return reason(`base fee ${baseFee} > maxFeePerGas ${maxFee}`);
    const ctx: PaymentContext = { chainId: CHAIN_ID, sender: addrOf(acct), nonce, gasLimit: q.gasLimit, maxFeePerGas: maxFee, maxPriorityFeePerGas: 0n, calls: [row.call], payerData: '0x' };
    if (row.kind === '0x53') {
      const chk = await checkPayment(rpc, env.sponsor, ctx, 'latest');
      const call = await callOk(rpc, payerCall({ from: addrOf(acct), to: row.call.to, data: row.call.data, value: row.call.value }, env.sponsor, q.gasLimit, maxFee), 'latest');
      const isDecline = row.expect.startsWith('DECLINED');
      const good = isDecline ? chk.decision !== 'Approved' : chk.decision === 'Approved' && (row.id === 'T1' ? !call.ok : call.ok);
      if (!good) return reason(`dry-run mismatch before sending: checkPayment ${chk.decision}, eth_call ${call.ok ? 'ok' : 'reverts'} (expected ${row.expect}); nothing sent`);
    } else {
      const c = await callOk(rpc, { from: addrOf(acct), to: env.sponsor, data: row.call.data }, 'latest');
      if (!(c.ok && c.out && BigInt(c.out) !== 0n)) return reason('dry-run willPay did not return true; nothing sent');
    }
    const s = await signRow(row, { nonce, gasLimit: q.gasLimit, maxFeePerGas: maxFee, sponsor: env.sponsor, key: keyOf(acct) });
    signed.push({ id: display, hash: s.hash, nonce });
    if (!o.broadcast) { book.push({ id: display, account: acct, nonce: Number(nonce), hash: s.hash, state: 'signed', gasLimit: String(q.gasLimit), maxFeePerGas: String(maxFee), worstCaseWei: String(worst), attempt: 1 }); say(`  ${display} signed (not sent: --no-send) nonce ${nonce} hash ${s.hash}`); return; }
    const entry: LedgerSend = prev ?? { id: display, account: acct, nonce: Number(nonce), hash: s.hash, state: 'signed', gasLimit: String(q.gasLimit), maxFeePerGas: String(maxFee), worstCaseWei: String(worst), attempt: 1 };
    if (!prev) book.push(entry);
    Object.assign(entry, { nonce: Number(nonce), hash: s.hash, state: 'signed', gasLimit: String(q.gasLimit), maxFeePerGas: String(maxFee), worstCaseWei: String(worst), attempt: resign ? 2 : entry.attempt });
    persist();
    // ---- send (one fee re-sign at most; systemic errors stop the run)
    let cur = s;
    let sendError: string | null = null;
    let resignTo: bigint | null = null;
    for (;;) {
      try {
        await rpc.call('eth_sendRawTransaction', [cur.raw], { unpinned: true });
        sendError = null;
        break;
      } catch (e) {
        if (!(e instanceof RpcError)) throw e;
        sendError = `${e.code} ${e.message}`;
        if (ALREADY_KNOWN.test(e.message)) {
          const seen = await rpc.call<unknown>('eth_getTransactionByHash', [cur.hash]);
          if (seen) { sendError = null; break; }
        }
        if (SYSTEMIC_ERROR.test(e.message)) { ledger!.blocked = `systemic sponsor error on ${display}: ${sendError}`; entry.state = 'rejected'; entry.error = sendError; persist(); stop = true; say(`  ${display} BLOCKED (systemic): ${sendError}`); return; }
        if (FEE_ERROR.test(e.message) && entry.attempt === 1) {
          const gp = big(await rpc.call<string>('eth_gasPrice', []));
          const fee2 = gp < plan.preflight.maxGasPriceWei ? gp : plan.preflight.maxGasPriceWei;
          if (fee2 > maxFee) {
            (entry.attempts ??= []).push({ hash: cur.hash, maxFeePerGas: String(maxFee), error: sendError });
            persist();
            resignTo = fee2;
          }
        }
        break;
      }
    }
    if (resignTo !== null) {
      say(`  ${display} fee-admission error (${sendError}); re-signing ONCE at ${resignTo} wei with every check re-run`);
      return sendOne({ ...q, maxFeePerGas: resignTo }, display, true);
    }
    if (sendError !== null) {
      entry.state = 'rejected'; entry.error = sendError; entry.hash = cur.hash; entry.observed = 'REJECTED_BEFORE_INCLUSION'; persist();
      say(`  ${display} REJECTED before inclusion: ${sendError}`);
      outcomes.set(display, { observed: 'REJECTED_BEFORE_INCLUSION', receipt: null });
      writeJson(join(runDir!, 'tx', `${display.replace("'", 'p')}-rejected.json`), { id: display, hash: cur.hash, raw: cur.raw, nonce: Number(nonce), error: sendError, gasLimit: q.gasLimit, maxFeePerGas: maxFee, account: acct, address: addrOf(acct) });
      return;
    }
    entry.state = 'sent'; persist();
    say(`  ${display} sent ${cur.hash} (nonce ${nonce})`);
    // ---- wait for the receipt (declines wait longer: 20 blocks or 120 s)
    const decline = row.expect.startsWith('DECLINED');
    const deadline = Date.now() + (decline ? 130_000 : 90_000);
    let receipt: RpcReceipt | null = null;
    while (Date.now() < deadline) {
      receipt = await rpc.call<RpcReceipt | null>('eth_getTransactionReceipt', [cur.hash], { unpinned: true });
      if (receipt) break;
      await sleep(1500);
    }
    if (!receipt) {
      entry.state = 'not_included'; entry.observed = 'NOT_INCLUDED'; persist();
      if (acct === 'A') stuck = { A: { maxFee } };
      say(`  ${display} NOT_INCLUDED after the bounded wait (hash ${cur.hash}); A's pending nonce is occupied`);
      outcomes.set(display, { observed: 'NOT_INCLUDED', receipt: null });
      writeJson(join(runDir!, 'tx', `${display.replace("'", 'p')}-notincluded.json`), { id: display, hash: cur.hash, raw: cur.raw, nonce: Number(nonce), gasLimit: q.gasLimit, maxFeePerGas: maxFee, account: acct, address: addrOf(acct) });
      return;
    }
    stuck = { A: null };
    const bn = await blockOf(receipt, cur.hash);
    const { status, observed } = observe(row, receipt);
    Object.assign(entry, { state: 'included', blockNumber: bn, status, observed }); persist();
    outcomes.set(display, { observed, receipt });
    const txObj = await rpc.call<unknown>('eth_getTransactionByHash', [cur.hash], { unpinned: true });
    writeJson(join(runDir!, 'tx', `${display.replace("'", 'p')}-${cur.hash.slice(2, 10)}.json`), { id: display, hash: cur.hash, raw: cur.raw, nonce: Number(nonce), account: acct, address: addrOf(acct), expected: row.expect, observed, tx: txObj, receipt });
    say(`  ${display} included block ${bn} status ${status} -> ${observed}  https://atlantic.pharosscan.xyz/tx/${cur.hash}`);
    // next send only after the head has advanced at least one block past this inclusion
    for (let i = 0; i < 60; i++) {
      const h = Number(big(await rpc.call<string>('eth_blockNumber', [], { unpinned: true })));
      if (h > bn) break;
      await sleep(1000);
    }
  };

  // resume: every ledger entry that already has a hash is resolved against the chain first and is never signed again
  if (o.broadcast) {
    for (const e of book.filter((x) => x.hash && (x.state === 'signed' || x.state === 'sent'))) {
      const row = rows.get(e.id.replace("'", ''))!;
      const tx = await rpc.call<unknown>('eth_getTransactionByHash', [e.hash], { unpinned: true });
      const rc = tx ? await rpc.call<RpcReceipt | null>('eth_getTransactionReceipt', [e.hash], { unpinned: true }) : null;
      if (rc) {
        const bn = await blockOf(rc, e.hash!);
        const ob = observe(row, rc);
        Object.assign(e, { state: 'included', blockNumber: bn, status: ob.status, observed: ob.observed });
        outcomes.set(e.id, { observed: ob.observed, receipt: rc });
        writeJson(join(runDir!, 'tx', `${e.id.replace("'", 'p')}-${e.hash!.slice(2, 10)}.json`), { id: e.id, hash: e.hash, nonce: e.nonce, account: e.account, address: addrOf(e.account), expected: row.expect, observed: ob.observed, tx, receipt: rc, adoptedOnResume: true });
        say(`  ${e.id} adopted on resume: included block ${bn} -> ${ob.observed}`);
      } else if (tx) {
        Object.assign(e, { state: 'not_included', observed: 'NOT_INCLUDED' });
        say(`  ${e.id} adopted on resume: on the node but not yet included (pending)`);
      } else {
        const n = big(await rpc.call<string>('eth_getTransactionCount', [addrOf(e.account), 'latest']));
        if (e.nonce === null || n > BigInt(e.nonce)) { ledger!.blocked = `resume: ${e.id} (${e.hash}) is not visible on the node but the account nonce moved past it; a human must reconcile`; persist(); return { ok: false, refused: [ledger!.blocked], ledger, runDir, signed }; }
        Object.assign(e, { state: 'rejected', error: 'signed before a crash and never reached the node (nonce unchanged)', observed: 'REJECTED_BEFORE_INCLUSION' });
      }
      persist();
    }
  }
  say(`${o.broadcast ? 'BROADCAST' : 'NO-SEND (sign + cap-check only)'}: ${SEND_ORDER.join(', ')} sequentially`);
  for (let qi = 0; qi < queue.length && !stop; qi++) {
    const q = queue[qi]!;
    if (q.id === 'T5' && stuck.A) { refused.push('T5: skipped, T2 is NOT_INCLUDED and would hang the same way (A nonce occupied)'); say('  T5 SKIPPED (T2 NOT_INCLUDED)'); continue; }
    const t0p = find("T0'");
    if (q.id === 'T4' && t0p && ['signed', 'sent', 'included', 'not_included'].includes(t0p.state)) { refused.push("T4: displaced by T0' (7-tx cap)"); say("  T4 DISPLACED by T0'"); continue; }
    await sendOne(q, q.id);
    if (q.id === 'T0' && o.broadcast && !stop) {
      const out = outcomes.get('T0');
      if (out && ['APPROVED_TARGET_REVERTED', 'DECLINED_SENDER_PAID', 'REJECTED_BEFORE_INCLUSION'].includes(out.observed)) {
        // conditional T0': same call, gas floor re-derived from T0's own receipt, checkPayment re-run inside sendOne
        const used = out.receipt ? big(out.receipt.gasUsed) : 0n;
        const floor = used > 0n ? (used * 110n + 99n) / 100n : q.gasLimit;
        const gas = [q.gasLimit * 3n / 2n, floor].reduce((m, x) => (x > m ? x : m));
        say(`  T0 observed ${out.observed}: queueing T0' (gas ${gas}, one retry)`);
        await sendOne({ id: 'T0', row: q.row, gasLimit: gas > 300_000n ? 300_000n : gas, maxFeePerGas: q.maxFeePerGas }, "T0'");
      }
    }
  }

  if (o.broadcast && runDir && ledger) {
    const post = await snapshot(rpc, env, 'post (taken by prove --broadcast after the last send)');
    writeJson(join(runDir, 'snapshots', 'post.json'), post);
    const blocks = book.filter((s) => s.blockNumber !== undefined).map((s) => s.blockNumber!).sort((a, b) => a - b);
    writeJson(join(runDir, 'range.json'), { from: blocks[0] ?? null, to: blocks.at(-1) ?? null, blocks: [...new Set(blocks)] });
    writeJson(join(runDir, 'observations.json'), { ledger, refused });
  }
  return { ok: !stop, refused, ledger, runDir, signed };
}
