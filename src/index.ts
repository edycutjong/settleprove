/**
 * Library entry point: the read-only engine behind the `settleprove` CLI, importable by other tools.
 * Nothing exported here signs or sends; the signing path (`prove --broadcast`) stays CLI-only.
 *
 *   import { Rpc, Chain, runAudit, runTxAudit, CHALLENGE_SPONSOR, REGISTRY_DEFAULT } from 'settleprove';
 *   const rpc = new Rpc({ url: 'https://atlantic.dplabs-internal.com' });
 *   const res = await runAudit({ chain: new Chain(rpc), sponsor: CHALLENGE_SPONSOR, registry: REGISTRY_DEFAULT, from: 34256218, to: 34256300 });
 */
export { Rpc, RpcError, ReplayMiss, UnpinnedRequest, type RpcOptions } from './rpc.js';
export { Chain, CHALLENGE_SPONSOR, REGISTRY_DEFAULT, LOG_WINDOW } from './chain.js';
export { runAudit, type AuditOptions, type AuditResult } from './engine.js';
export { classifyTx, effectivePrice, findWriteCandidates, quotaEvents, malformedQuotaLogs, receiptStatus } from './classify.js';
export { reconcileBlock, budgetDelta, summarize, applyEquation, declinePaymentProved, type Summary } from './reconcile.js';
export { runTxAudit, answerLine, explainRow, reservationPair, pairLine, type TxAudit, type TxAuditResult, type TxAuditState } from './txmode.js';
export { computeSize, bisectMinGas, checkPayment, isExecutionFailure, type CallSpec, type SizeInput, type SizePlan } from './sizer.js';
export { decodeSigned, encodeSigned, fromRpcTx, verifyRpcIdentity, Codec53Error } from './codec53.js';
export { runVerify, type VerifyResult, type VerifyRow } from './prove/verify.js';
export type * from './types.js';
