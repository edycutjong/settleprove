/** Typed read helpers over `Rpc`. Every state read is block-pinned so it can be cached and replayed. */
import { QUOTA_RESERVED_TOPIC, SELECTORS } from './abi.js';
import { Rpc, RpcError, hexQty } from './rpc.js';
import type { Hex, RpcBlock, RpcLog, RpcReceipt } from './types.js';
import { pad32 } from './util.js';

export const REGISTRY_DEFAULT: Hex = '0x6971878d08a820dcd2ac83a879752788ade4f6c5';
export const CHALLENGE_SPONSOR: Hex = '0xfa219F1493D5ee63cEbC266327E40F0A299D431B';
/** Public endpoint caps eth_getLogs at 1,000 blocks (measured: 1,000 accepted inclusive, 1,001 refused). */
export const LOG_WINDOW = 1000;

export class Chain {
  constructor(readonly rpc: Rpc) {}

  /** `QuotaReserved` logs of `sponsor` over [from, to], split into <= 1,000-block windows. */
  async quotaLogs(sponsor: Hex, from: number, to: number, senderTopic?: Hex): Promise<{ logs: RpcLog[]; windows: number; failedWindows: { from: number; to: number }[] }> {
    const logs: RpcLog[] = [];
    const failedWindows: { from: number; to: number }[] = [];
    let windows = 0;
    for (let s = from; s <= to; s += LOG_WINDOW) {
      const e = Math.min(to, s + LOG_WINDOW - 1);
      windows++;
      const topics: (Hex | null)[] = [QUOTA_RESERVED_TOPIC];
      if (senderTopic) topics.push(senderTopic);
      try {
        logs.push(...(await this.rpc.call<RpcLog[]>('eth_getLogs', [{ fromBlock: hexQty(s), toBlock: hexQty(e), address: sponsor, topics }])));
      } catch (err) {
        if (err instanceof RpcError || (err as Error).name === 'ReplayMiss') failedWindows.push({ from: s, to: e });
        else throw err;
      }
    }
    return { logs, windows, failedWindows };
  }

  block(n: number): Promise<RpcBlock | null> {
    return this.rpc.call<RpcBlock | null>('eth_getBlockByNumber', [hexQty(n), true]);
  }

  /** All receipts of a block: `eth_getBlockReceipts` when the node has it, else one receipt per tx. */
  async receipts(b: RpcBlock): Promise<Map<string, RpcReceipt>> {
    const m = new Map<string, RpcReceipt>();
    if (b.transactions.length === 0) return m;
    let list: RpcReceipt[] | null = null;
    try {
      list = await this.rpc.call<RpcReceipt[] | null>('eth_getBlockReceipts', [b.number]);
    } catch (e) {
      if (!(e instanceof RpcError)) throw e;
    }
    if (list && list.length === b.transactions.length) {
      for (const r of list) m.set(r.transactionHash.toLowerCase(), r);
      return m;
    }
    for (const t of b.transactions) {
      const r = await this.rpc.call<RpcReceipt | null>('eth_getTransactionReceipt', [t.hash]);
      if (r) m.set(t.hash.toLowerCase(), r);
    }
    return m;
  }

  /** `eth_call` returning one uint256 at a pinned block; null when the node cannot serve that state (pruned / reverted). */
  async uintAt(to: Hex, data: Hex, block: number): Promise<bigint | null> {
    try {
      const r = await this.rpc.call<string>('eth_call', [{ to, data }, hexQty(block)]);
      return r && r.length >= 66 ? BigInt(r.slice(0, 66)) : null;
    } catch (e) {
      if (e instanceof RpcError) return null;
      throw e;
    }
  }

  lockedBalance(registry: Hex, sponsor: Hex, block: number): Promise<bigint | null> {
    return this.uintAt(registry, `${SELECTORS.lockedBalanceOf}${pad32(sponsor)}` as Hex, block);
  }

  remainingBudget(sponsor: Hex, account: Hex, block: number): Promise<bigint | null> {
    return this.uintAt(sponsor, `${SELECTORS.remainingBudgetWei}${pad32(account)}` as Hex, block);
  }

  async balance(account: Hex, block: number): Promise<bigint | null> {
    try {
      return BigInt(await this.rpc.call<string>('eth_getBalance', [account, hexQty(block)]));
    } catch (e) {
      if (e instanceof RpcError) return null;
      throw e;
    }
  }
}
