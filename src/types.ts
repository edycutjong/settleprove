/** Shared shapes for the audit engine. Wei values are bigint in memory and decimal strings in JSONL. */
export type Hex = `0x${string}`;

export type TxVerdict =
  | 'SPONSORED_OK'
  | 'APPROVED_TARGET_REVERTED'
  | 'DECLINED_SENDER_PAID'
  | 'RESERVED_WITHOUT_SPONSORED_TX'
  | 'UNRESOLVED';

export type BlockVerdict = 'MATCHED' | 'PARTIAL_DEBIT' | 'NOT_RECONCILABLE' | 'UNEXPLAINED';
export type Tier = 'VERIFIED' | 'INFERRED' | 'UNOBSERVABLE';
export type Basis = 'SETTLEMENT_RECONCILED' | 'RECEIPT_ONLY' | 'UNOBSERVABLE';
export type FeeFormula = 'gasUsed' | 'gasLimit' | 'neither';

/** Subset of the JSON-RPC transaction object the engine reads (field names as the node returns them). */
export interface RpcTx {
  hash: Hex;
  from: Hex;
  to: Hex | null;
  type: Hex;
  nonce: Hex;
  input: Hex;
  value: Hex;
  gas: Hex;
  maxFeePerGas?: Hex;
  maxPriorityFeePerGas?: Hex;
  gasPrice?: Hex;
  payer?: Hex;
  transactionIndex: Hex;
}

export interface RpcLog {
  address: Hex;
  topics: Hex[];
  data: Hex;
  logIndex: Hex;
  transactionHash: Hex;
  blockNumber: Hex;
}

export interface RpcReceipt {
  transactionHash: Hex;
  transactionIndex: Hex;
  blockNumber?: Hex;
  from: Hex;
  to: Hex | null;
  status: Hex;
  gasUsed: Hex;
  effectiveGasPrice?: Hex;
  logs: RpcLog[];
}

export interface RpcBlock {
  number: Hex;
  hash: Hex;
  baseFeePerGas?: Hex;
  transactions: RpcTx[];
}

export interface QuotaReservedEvent {
  sender: Hex;
  nonce: bigint;
  reservedWei: bigint;
  remainingWei: bigint;
  txHash: Hex;
  logIndex: number;
}

export interface TxRow {
  kind: 'tx';
  hash: Hex;
  block: number;
  index: number;
  sender: Hex;
  type: Hex;
  payer: Hex | null;
  to: Hex | null;
  selector: Hex | null;
  input: Hex;
  /** receipt status; null when the receipt is missing or its status is not 0/1 (the row is then UNRESOLVED) */
  status: 0 | 1 | null;
  gasLimit: bigint;
  maxFeePerGas: bigint | null;
  gasUsed: bigint;
  effectiveGasPrice: bigint;
  effectiveGasPriceSource: 'receipt' | 'computed' | 'unavailable';
  /** gasUsed x effectiveGasPrice, set only for approved sponsored txs (the vault-side obligation) */
  feeObligationWei: bigint | null;
  reservedWei: bigint | null;
  remainingWei: bigint | null;
  verdict: TxVerdict;
  tier: Tier;
  /** sender balance(N) - balance(N-1), null when unread */
  senderBalanceDeltaWei: bigint | null;
  /** set by the sender balance equation: true closed, false open; absent when it was not attempted */
  senderEquationClosed?: boolean;
  /** the sender's measured charge for sender-paid rows (declines, direct willPay) under the formula that closed */
  senderChargeWei: bigint | null;
  feeFormula: FeeFormula | null;
  notes: string[];
}

export interface BudgetDelta {
  sender: Hex;
  beforeWei: bigint | null;
  afterWei: bigint | null;
  reservedWei: bigint;
  /** null = the budget could not be read at N-1/N */
  ok: boolean | null;
}

export interface WriteCandidate {
  hash: Hex;
  selector: Hex | null;
  reason: 'to-registry' | 'sponsor-call' | 'registry-log';
}

export interface BlockRecord {
  kind: 'block';
  block: number;
  basis: Basis;
  vaultBefore: bigint | null;
  vaultAfter: bigint | null;
  chargedWei: bigint | null;
  owedWei: bigint;
  residualWei: bigint | null;
  verdict: BlockVerdict | null;
  tier: Tier;
  owedZero: boolean;
  writeCandidates: WriteCandidate[];
  budgetDeltas: BudgetDelta[];
  /** (hash, to, selector) of every OTHER tx in the block, kept for a reader judging an UNEXPLAINED headline */
  otherTxs: { hash: Hex; to: Hex | null; selector: Hex | null }[];
  /** a tx to the sponsor other than willPay/checkPayment is in the block (budget writes possible) */
  sponsorAdminTx: boolean;
}
