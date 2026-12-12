import { readFileSync } from 'node:fs';
import { describe, it, expect } from 'vitest';
import { QUOTA_RESERVED_TOPIC, SELECTORS, sigTopic } from '../src/abi.js';

describe('selectors and topics are re-derived from signatures', () => {
  it('QuotaReserved topic0 equals the topic of a real log emitted by ChallengeSponsor (block 34,256,492)', () => {
    const fx = JSON.parse(readFileSync(new URL('../fixtures/receipt-62cbe53c.rpc.json', import.meta.url), 'utf8'));
    const log = fx.response.result.logs[0];
    expect(log.address).toBe('0xfa219f1493d5ee63cebc266327e40f0a299d431b');
    expect(log.topics[0]).toBe(QUOTA_RESERVED_TOPIC);
    expect(QUOTA_RESERVED_TOPIC.startsWith('0x4efe7c07')).toBe(true);
  });
  it('willPay selector is the 0x1e0cf379 the EIP fixes', () => expect(SELECTORS.willPay).toBe('0x1e0cf379'));
  it('selectors match the values actually sent to the chain in evidence/kill-tests-raw.jsonl', () => {
    const raw = readFileSync(new URL('../evidence/kill-tests-raw.jsonl', import.meta.url), 'utf8');
    for (const sel of [SELECTORS.lockedBalanceOf, SELECTORS.maxGasPriceOf, SELECTORS.granted, SELECTORS.remainingBudgetWei, SELECTORS.registry, SELECTORS.allowedTarget, SELECTORS.maxGasLimitPerTx]) {
      expect(raw.includes(`"data":"${sel}`)).toBe(true);
    }
    expect(raw.includes(`"data":"${SELECTORS.checkPayment}`)).toBe(true);
  });
  it('selectors match the fixed values', () => {
    expect(SELECTORS.lockedBalanceOf).toBe('0x59355736');
    expect(SELECTORS.maxGasPriceOf).toBe('0xf96f3820');
    expect(SELECTORS.granted).toBe('0x85aa6e09');
    expect(SELECTORS.remainingBudgetWei).toBe('0x41c354d9');
    expect(SELECTORS.registry).toBe('0x7b103999');
    expect(SELECTORS.run).toBe('0xa444f5e9'); // the sponsor's allowedSelector, read live
  });
  it('a different signature gives a different topic', () => expect(sigTopic('QuotaReserved(address,uint64,uint256)')).not.toBe(QUOTA_RESERVED_TOPIC));
});
