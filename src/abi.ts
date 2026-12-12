/**
 * Selectors and event topics, derived from signatures at load time (never pasted constants).
 * Each one is re-derived from its signature and then checked against a captured chain log
 * (test/abi.test.ts), so a wrong signature fails a test instead of silently matching nothing.
 */
import { keccak256, toHex, slice } from 'viem';
import type { Hex } from 'viem';

/**
 * PaymentContext as the deployed ChallengeSponsor / the starter kit's ISponsor declare it. The EIP text names
 * field 6 `maxPriorityFeePerGas` where the kit says `effectivePriorityFeePerGas`; parameter names are not part
 * of a selector, so both give willPay = 0x1e0cf379 (asserted in test/abi.test.ts).
 */
const PAYMENT_CONTEXT_TYPES = '(uint256,address,uint64,uint64,uint256,uint256,(address,uint256,bytes)[],bytes)';

export const sigTopic = (signature: string): Hex => keccak256(toHex(signature));
export const sigSelector = (signature: string): Hex => slice(sigTopic(signature), 0, 4);

export const SIGNATURES = {
  quotaReserved: 'QuotaReserved(address,uint64,uint256,uint256)',
  willPay: `willPay(${PAYMENT_CONTEXT_TYPES})`,
  checkPayment: `checkPayment(${PAYMENT_CONTEXT_TYPES})`,
  granted: 'granted(address)',
  remainingBudgetWei: 'remainingBudgetWei(address)',
  allowedTarget: 'allowedTarget()',
  allowedSelector: 'allowedSelector()',
  maxGasLimitPerTx: 'maxGasLimitPerTx()',
  lockedBalanceOf: 'lockedBalanceOf(address)',
  maxGasPriceOf: 'maxGasPriceOf(address)',
  registry: 'registry()',
  run: 'run(uint256)',
  ping: 'ping()',
} as const;

export const QUOTA_RESERVED_TOPIC = sigTopic(SIGNATURES.quotaReserved);
export const SELECTORS = {
  willPay: sigSelector(SIGNATURES.willPay),
  checkPayment: sigSelector(SIGNATURES.checkPayment),
  granted: sigSelector(SIGNATURES.granted),
  remainingBudgetWei: sigSelector(SIGNATURES.remainingBudgetWei),
  allowedTarget: sigSelector(SIGNATURES.allowedTarget),
  allowedSelector: sigSelector(SIGNATURES.allowedSelector),
  maxGasLimitPerTx: sigSelector(SIGNATURES.maxGasLimitPerTx),
  lockedBalanceOf: sigSelector(SIGNATURES.lockedBalanceOf),
  maxGasPriceOf: sigSelector(SIGNATURES.maxGasPriceOf),
  registry: sigSelector(SIGNATURES.registry),
  run: sigSelector(SIGNATURES.run),
  ping: sigSelector(SIGNATURES.ping),
} as const;

/**
 * ChallengeSponsor `Decision` enum order, read from the kit's contracts/ChallengeSponsor.sol at 9e5d8d65 (a
 * source outside this repo). The live `checkPayment` results in evidence/kill-tests.json (abiFacts.checkPayment)
 * confirm indices 0, 5, 6, 7, 8 (Approved, WrongTarget, NonZeroValue, WrongSelector, GasLimitTooHigh).
 */
export const DECISIONS = [
  'Approved', 'Paused', 'WrongChain', 'SenderMismatch', 'NotSingleCall',
  'WrongTarget', 'NonZeroValue', 'WrongSelector', 'GasLimitTooHigh', 'InsufficientBudget',
] as const;
