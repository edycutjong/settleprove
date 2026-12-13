/**
 * Printed claims need evidence: every verdict sentence, total and gate states only what the data behind it proves.
 * Each case below is a branch where an earlier version printed more than it had measured (found in an outside
 * architecture review). The committed evidence does not hit these branches, so these tests are the only proof they hold.
 */
import { cpSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { QUOTA_RESERVED_TOPIC } from '../src/abi.js';
import { CHALLENGE_SPONSOR, Chain } from '../src/chain.js';
import { classifyTx, receiptStatus } from '../src/classify.js';
import { runAudit } from '../src/engine.js';
import { declinePaymentProved, summarize } from '../src/reconcile.js';
import { Rpc, RpcError } from '../src/rpc.js';
import { bisectMinGas, isExecutionFailure } from '../src/sizer.js';
import { runVerify } from '../src/prove/verify.js';
import { answerLine, explainRow, reservationPair, type TxAudit } from '../src/txmode.js';
import type { Hex, RpcReceipt, RpcTx, TxRow } from '../src/types.js';

const FIX = join(import.meta.dirname, '..', 'fixtures', 'blocks-cache');
const BLOCKS = [34256368, 34256492, 34277324, 34298018, 34314875, 34449210, 34480154];
const audit = () => runAudit({ chain: new Chain(new Rpc({ cacheDir: FIX, replay: true })), sponsor: CHALLENGE_SPONSOR, blocks: BLOCKS, concurrency: 3 });

const SENDER = ('0x' + 'b2'.repeat(20)) as Hex;
const word = (n: bigint): string => n.toString(16).padStart(64, '0');
const tx = (over: Partial<RpcTx> = {}): RpcTx => ({
  hash: ('0x' + '11'.repeat(32)) as Hex, from: SENDER, to: ('0x' + 'cc'.repeat(20)) as Hex, type: '0x53', nonce: '0x2', input: '0xa444f5e9' as Hex,
  value: '0x0', gas: '0x9c40', maxFeePerGas: '0x3b9aca00', maxPriorityFeePerGas: '0x0', payer: CHALLENGE_SPONSOR, transactionIndex: '0x0', ...over,
});
const qrLog = (over: { topics?: Hex[]; data?: Hex } = {}) => ({
  address: CHALLENGE_SPONSOR, topics: over.topics ?? [QUOTA_RESERVED_TOPIC, `0x${'0'.repeat(24)}${SENDER.slice(2)}` as Hex, `0x${word(2n)}` as Hex],
  data: over.data ?? (`0x${word(40_000_000_000_000n)}${word(1_000_000_000_000_000n)}` as Hex), logIndex: '0x0' as Hex, transactionHash: tx().hash, blockNumber: '0x1' as Hex,
});
const receipt = (over: Partial<RpcReceipt> = {}): RpcReceipt => ({
  transactionHash: tx().hash, transactionIndex: '0x0', from: SENDER, to: tx().to, status: '0x1', gasUsed: '0x85da', effectiveGasPrice: '0x3b9aca00', logs: [qrLog()], ...over,
});
const ctx = { sponsor: CHALLENGE_SPONSOR, registry: '0x6971878d08a820dcd2ac83a879752788ade4f6c5' as Hex, baseFeePerGas: 1_000_000_000n };

describe('receipt status and sponsor logs are parsed, never guessed', () => {
  it('reads status as a quantity: 0x01 is success, 0x2 is not a status', () => {
    expect(receiptStatus('0x1')).toBe(1);
    expect(receiptStatus('0x01')).toBe(1);
    expect(receiptStatus('0x0')).toBe(0);
    expect(receiptStatus('0x2')).toBeNull();
    expect(classifyTx(tx(), receipt({ status: '0x01' }), 1, ctx)!.verdict).toBe('SPONSORED_OK');
    const bad = classifyTx(tx(), receipt({ status: '0x2' }), 1, ctx)!;
    expect(bad.verdict).toBe('UNRESOLVED');
    expect(bad.notes.join(' ')).toContain('receipt status 0x2 is not 0 or 1');
  });

  it('a QuotaReserved that does not decode makes the row UNRESOLVED, never a decline from "no log"', () => {
    const r = classifyTx(tx(), receipt({ status: '0x0', logs: [qrLog({ data: '0x1234' as Hex })] }), 1, ctx)!;
    expect(r.verdict).toBe('UNRESOLVED');
    expect(r.notes.join(' ')).toContain('do not decode');
    // the same tx with no sponsor log at all is the documented decline
    expect(classifyTx(tx(), receipt({ status: '0x0', logs: [] }), 1, ctx)!.verdict).toBe('DECLINED_SENDER_PAID');
  });
});

describe('the answer line claims a payment only when it was measured', () => {
  it('a decline whose balance equation is open says the payment was not established', async () => {
    const d = (await audit()).rows.find((x) => x.verdict === 'DECLINED_SENDER_PAID')!;
    expect(declinePaymentProved(d)).toBe(true); // the real fixture decline closes under gasUsed (VERIFIED)
    expect(answerLine(d, CHALLENGE_SPONSOR)).toMatch(/^paid by the sender .*\(27_399_000_000_000 wei\)/);
    const open: TxRow = { ...d, tier: 'INFERRED', feeFormula: 'neither' };
    expect(declinePaymentProved(open)).toBe(false);
    expect(answerLine(open, CHALLENGE_SPONSOR)).toMatch(/^sender payment not established \(balance equation open\)/);
    expect(answerLine(open, CHALLENGE_SPONSOR)).not.toContain('paid by');
    const blk = (await audit()).blocks.find((b) => b.block === d.block)!;
    expect(explainRow(open, blk, CHALLENGE_SPONSOR).join(' ')).toContain('Who paid: not established');
  });

  it('an unpriced approved row never prints "= 0 wei" or a reserved-vs-settled gap', async () => {
    const r = await audit();
    const ok = r.rows.find((x) => x.verdict === 'SPONSORED_OK')!;
    const blk = r.blocks.find((b) => b.block === ok.block)!;
    const unpriced: TxRow = { ...ok, feeObligationWei: null, effectiveGasPrice: 0n, effectiveGasPriceSource: 'unavailable' };
    const text = explainRow(unpriced, blk, CHALLENGE_SPONSOR).join(' ');
    expect(text).toContain('Fee obligation: not established (effective gas price unavailable)');
    expect(text).not.toMatch(/= 0 wei/);
  });
});

describe('the "same call" pair needs the same target and the same work', () => {
  it('pairs two rows only when sender, target, calldata, gasUsed and price all match', async () => {
    const ok = (await audit()).rows.find((x) => x.verdict === 'SPONSORED_OK' && x.reservedWei !== null && x.feeObligationWei !== null)!;
    const high: TxRow = { ...ok, hash: ('0x' + 'ab'.repeat(32)) as Hex, reservedWei: ok.reservedWei! * 7n };
    const wrap = (row: TxRow) => ({ row }) as unknown as TxAudit;
    expect(reservationPair([wrap(high), wrap(ok)])).not.toBeNull();
    expect(reservationPair([wrap({ ...high, to: ('0x' + 'dd'.repeat(20)) as Hex }), wrap(ok)])).toBeNull();
    // same fee reached by a different gasUsed x price split is not "the same work"
    expect(reservationPair([wrap({ ...high, gasUsed: ok.gasUsed * 2n, effectiveGasPrice: ok.effectiveGasPrice / 2n }), wrap(ok)])).toBeNull();
  });
});

describe('the footer never certifies what it did not reconcile', () => {
  it('a budget mismatch next to a sponsor admin call is not clean, and is counted separately', async () => {
    const r = await audit();
    const blocks = r.blocks.map((b, i) => (i === 0 ? { ...b, sponsorAdminTx: true, budgetDeltas: b.budgetDeltas.map((d) => ({ ...d, ok: false })) } : b));
    const s = summarize({ sponsor: CHALLENGE_SPONSOR, from: null, to: null, blocksScanned: blocks.length, rows: r.rows, blocks });
    expect(s.discrepancies.budgetRows).toBe(0);
    expect(s.adminBlockBudgetRows).toBeGreaterThan(0);
    expect(s.cleanStatement).toBe(false);
  });

  it('a PARTIAL_DEBIT shortfall is stated on its own and never folded into the vault book totals', async () => {
    const r = await audit();
    const i = r.blocks.findIndex((b) => b.owedWei > 0n);
    const b0 = r.blocks[i]!;
    const blocks = r.blocks.map((b, j) => (j === i ? { ...b, verdict: 'PARTIAL_DEBIT' as const, chargedWei: b0.owedWei - 5n } : b));
    const s = summarize({ sponsor: CHALLENGE_SPONSOR, from: null, to: null, blocksScanned: blocks.length, rows: r.rows, blocks });
    expect(s.partialShortfallWei).toBe(5n);
    expect(s.sumChargedWei).toBe(s.sumOwedWei);
  });

  it('an empty block set is never a clean statement', () => {
    const s = summarize({ sponsor: CHALLENGE_SPONSOR, from: 1, to: 2, blocksScanned: 2, rows: [], blocks: [] });
    expect(s.cleanStatement).toBe(false);
    expect(s.cleanBlockers).toContain('no activity block was reconciled');
  });
});

describe('size reads only an execution failure as "this gas is too low"', () => {
  const rpcAnswering = (code: number) => new Rpc({
    sleep: async () => {},
    fetchImpl: (async (_u: unknown, init: { body: string }) => {
      const { id } = JSON.parse(init.body);
      return { status: 200, text: async () => JSON.stringify({ jsonrpc: '2.0', id, error: { code, message: 'x' } }) };
    }) as never,
  });
  const spec = { from: SENDER, to: tx().to!, data: '0xa444f5e9' as Hex };

  it('a refused request (invalid params) throws instead of being read as a revert', async () => {
    await expect(bisectMinGas(rpcAnswering(-32602), spec, CHALLENGE_SPONSOR, 1_000_000_000n, '0x1')).rejects.toBeInstanceOf(RpcError);
  });

  it('an execution error at the gas cap means nothing to size (null), as before', async () => {
    expect(await bisectMinGas(rpcAnswering(3), spec, CHALLENGE_SPONSOR, 1_000_000_000n, '0x1')).toBeNull();
  });
});

describe('round-2 review, second pass', () => {
  it('Atlantic\'s out-of-gas code (-32015) is an execution failure; a refused request is not', () => {
    expect(isExecutionFailure(new RpcError(-32015, 'The execution has run out of gas.'))).toBe(true);
    expect(isExecutionFailure(new RpcError(3, 'execution reverted: '))).toBe(true);
    expect(isExecutionFailure(new RpcError(-32602, 'invalid params'))).toBe(false);
    expect(isExecutionFailure(new RpcError(-32005, 'limit exceeded'))).toBe(false);
  });

  it('a plain tx carrying another sender\'s QuotaReserved is UNRESOLVED, not that sender\'s reservation', () => {
    const plain = tx({ type: '0x2', payer: undefined, from: ('0x' + 'a1'.repeat(20)) as Hex });
    expect(classifyTx(plain, receipt({ from: plain.from }), 1, ctx)!.verdict).toBe('UNRESOLVED');
    const own = tx({ type: '0x2', payer: undefined, to: CHALLENGE_SPONSOR });
    const r = classifyTx(own, receipt({ to: CHALLENGE_SPONSOR }), 1, ctx)!;
    expect(r.verdict).toBe('RESERVED_WITHOUT_SPONSORED_TX');
    expect(answerLine(r, CHALLENGE_SPONSOR)).toContain('direct call to the sponsor');
    const via = classifyTx(tx({ type: '0x2', payer: undefined }), receipt(), 1, ctx)!;
    expect(answerLine(via, CHALLENGE_SPONSOR)).toContain('call path not traced');
  });

  it('a pending tx object is never cached (it would read PENDING forever)', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'sp-pend-'));
    let calls = 0;
    const rpc = new Rpc({ cacheDir: dir, sleep: async () => {}, fetchImpl: (async (_u: unknown, init: { body: string }) => {
      calls++;
      const { id } = JSON.parse(init.body);
      return { status: 200, text: async () => JSON.stringify({ jsonrpc: '2.0', id, result: { hash: tx().hash, blockNumber: null } }) };
    }) as never });
    await rpc.call('eth_getTransactionByHash', [tx().hash]);
    await rpc.call('eth_getTransactionByHash', [tx().hash]);
    expect(calls).toBe(2);
  });

  it('prove --verify fails when the ledger is missing planned rows (a truncated ledger cannot pass)', async () => {
    const ev = join(import.meta.dirname, '..', 'evidence');
    const dir = mkdtempSync(join(tmpdir(), 'sp-trunc-'));
    cpSync(join(ev, 'plan.json'), join(dir, 'plan.json'));
    const ledger = JSON.parse(readFileSync(join(ev, 'send-ledger.json'), 'utf8'));
    const full = await runVerify(ev, new Rpc({ cacheDir: join(ev, 'rpc-cache'), replay: true }));
    expect(full.ok).toBe(true);
    ledger.sends = ledger.sends.filter((x: { id: string }) => ['T0', 'T1', 'T6'].includes(x.id));
    writeFileSync(join(dir, 'send-ledger.json'), JSON.stringify({ ...ledger, runDir: dir }));
    const cut = await runVerify(dir, new Rpc({ cacheDir: join(ev, 'rpc-cache'), replay: true }));
    expect(cut.ok).toBe(false);
    expect(cut.gates.find((g) => g.name.startsWith('every recorded tx'))!.detail).toContain('T2 missing from the ledger');
  });
});

describe('round-3 review (arch, second pass)', () => {
  it('an unreadable status is null and never printed as "reverted"', async () => {
    const bad = classifyTx(tx(), receipt({ status: '0x2' }), 1, ctx)!;
    expect(bad.status).toBeNull();
    const blk = (await audit()).blocks[0]!;
    expect(explainRow({ ...bad, block: blk.block }, blk, CHALLENGE_SPONSOR)[0]).toContain('no readable receipt status');
  });

  it('non-hex QuotaReserved data is counted as malformed (UNRESOLVED), not thrown', () => {
    const r = classifyTx(tx(), receipt({ status: '0x0', logs: [qrLog({ data: ('0x' + 'zz'.repeat(64)) as Hex })] }), 1, ctx)!;
    expect(r.verdict).toBe('UNRESOLVED');
  });

  it('"the sender paid no fee" needs a closed sender equation', async () => {
    const r = await audit();
    const ok = r.rows.find((x) => x.verdict === 'SPONSORED_OK' && x.senderBalanceDeltaWei !== null)!;
    const blk = r.blocks.find((b) => b.block === ok.block)!;
    expect(explainRow(ok, blk, CHALLENGE_SPONSOR).join(' ')).toContain('paid no fee');
    const open = { ...ok, senderEquationClosed: false };
    const t = explainRow(open, blk, CHALLENGE_SPONSOR).join(' ');
    expect(t).not.toContain('paid no fee');
    expect(t).toContain('does not close');
  });

  it('"settled" is said only for a MATCHED block', async () => {
    const r = await audit();
    const ok = r.rows.find((x) => x.verdict === 'SPONSORED_OK')!;
    const blk = r.blocks.find((b) => b.block === ok.block)!;
    expect(answerLine(ok, CHALLENGE_SPONSOR, blk)).toContain('that settled');
    const nr = { ...blk, verdict: 'NOT_RECONCILABLE' as const };
    expect(answerLine(ok, CHALLENGE_SPONSOR, nr)).toContain('vault settlement not reconciled');
    expect(explainRow(ok, nr, CHALLENGE_SPONSOR).join(' ')).not.toContain('as the vault was charged');
  });

  it('a refused code is not an execution failure even if its message mentions gas', () => {
    expect(isExecutionFailure(new RpcError(-32005, 'limit exceeded: out of gas budget'))).toBe(false);
    expect(isExecutionFailure(new RpcError(-32000, 'execution reverted'))).toBe(true);
  });

  it('a skipped planned row fails verification unless the frozen plan allowed SKIPPED', async () => {
    const ev = join(import.meta.dirname, '..', 'evidence');
    const dir = mkdtempSync(join(tmpdir(), 'sp-skip-'));
    cpSync(join(ev, 'plan.json'), join(dir, 'plan.json'));
    const ledger = JSON.parse(readFileSync(join(ev, 'send-ledger.json'), 'utf8'));
    ledger.sends = ledger.sends.map((x: { id: string }) => (x.id === 'T4' ? { id: 'T4', state: 'skipped', hash: null, reason: 'test' } : x));
    writeFileSync(join(dir, 'send-ledger.json'), JSON.stringify({ ...ledger, runDir: dir }));
    const v = await runVerify(dir, new Rpc({ cacheDir: join(ev, 'rpc-cache'), replay: true }));
    expect(v.rows.find((x) => x.id === 'T4')!.observed).toBe('SKIPPED');
    expect(v.ok).toBe(false);
  });
});
