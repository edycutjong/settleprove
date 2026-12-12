/**
 * Independent codec for the Pharos type-0x53 sponsored transaction (EIP "sponsored transaction").
 *
 * Written from the EIP text (`TX_TYPE 0x53`, 14-field payload, `sender_digest`, `payer_digest`) and
 * anchored by test/codec53.test.ts to (1) the EIP's published known-answer vector and (2) real
 * Atlantic transactions whose hash this encoder reproduces. No code is taken from the starter kit.
 * Only primitives are imported from viem (RLP, keccak256, secp256k1 sign/recover).
 * Decoding is shape-strict; value constraints live in `validateFields` (see decodeSigned).
 */
import { fromRlp, keccak256, toRlp, concat, hexToBytes, bytesToHex, recoverAddress } from 'viem';
import { sign } from 'viem/accounts';
import type { Address, Hex } from 'viem';

export const TX_TYPE = 0x53;
export const PAYER_AUTHORIZATION_MAGIC = 0x00;
export const TX_TYPE_HEX: Hex = '0x53';
export const FIELD_COUNT = 14;

const U64_MAX = (1n << 64n) - 1n;
/** secp256k1 group order n and n/2 (EIP-2 low-s bound). */
export const SECP256K1_N = 0xfffffffffffffffffffffffffffffffebaaedce6af48a03bbfd25e8cd0364141n;
export const SECP256K1_HALF_N = SECP256K1_N / 2n;

export interface AccessItem {
  address: Address;
  storageKeys: Hex[];
}

/** Everything the sender signs (fields 1-11 of the payload). */
export interface Tx53Unsigned {
  chainId: bigint;
  nonce: bigint;
  maxPriorityFeePerGas: bigint;
  maxFeePerGas: bigint;
  gasLimit: bigint;
  /** `null` = contract creation (encoded as the empty byte string). */
  to: Address | null;
  value: bigint;
  data: Hex;
  accessList: AccessItem[];
  payer: Address;
  payerData: Hex;
}

/** The full 14-field payload: the unsigned fields plus the sender signature `(y_parity, r, s)`. */
export interface Tx53 extends Tx53Unsigned {
  yParity: 0 | 1;
  r: bigint;
  s: bigint;
}

/** Minimal big-endian RLP integer: zero is the empty string, no leading zero byte. */
export function rlpInt(n: bigint): Hex {
  if (n < 0n) throw new Error('negative integer cannot be RLP-encoded');
  if (n === 0n) return '0x';
  let h = n.toString(16);
  if (h.length % 2) h = '0' + h;
  return `0x${h}`;
}

function rlpAddressOrEmpty(a: Address | null): Hex {
  return a === null ? '0x' : (a.toLowerCase() as Hex);
}

function accessListRlp(list: AccessItem[]): Hex[][] | unknown[] {
  return list.map((i) => [i.address.toLowerCase() as Hex, i.storageKeys.map((k) => k.toLowerCase() as Hex)]);
}

function unsignedFields(t: Tx53Unsigned): unknown[] {
  return [
    rlpInt(t.chainId),
    rlpInt(t.nonce),
    rlpInt(t.maxPriorityFeePerGas),
    rlpInt(t.maxFeePerGas),
    rlpInt(t.gasLimit),
    rlpAddressOrEmpty(t.to),
    rlpInt(t.value),
    t.data,
    accessListRlp(t.accessList),
    t.payer.toLowerCase() as Hex,
    t.payerData,
  ];
}

const rlp = (v: unknown): Hex => toRlp(v as never);

/** sender_digest = keccak256(0x53 || rlp([chain_id, nonce, prio, max_fee, gas_limit, to, value, data, access_list, payer, payer_data])) */
export function senderDigest(t: Tx53Unsigned): Hex {
  return keccak256(concat([TX_TYPE_HEX, rlp(unsignedFields(t))]));
}

/** payer_digest = keccak256(0x53 || 0x00 || rlp([chain_id, sender, nonce, prio, max_fee, gas_limit])) */
export function payerDigest(
  p: Pick<Tx53Unsigned, 'chainId' | 'nonce' | 'maxPriorityFeePerGas' | 'maxFeePerGas' | 'gasLimit'> & { sender: Address },
): Hex {
  const body = rlp([
    rlpInt(p.chainId),
    p.sender.toLowerCase() as Hex,
    rlpInt(p.nonce),
    rlpInt(p.maxPriorityFeePerGas),
    rlpInt(p.maxFeePerGas),
    rlpInt(p.gasLimit),
  ]);
  return keccak256(concat([TX_TYPE_HEX, '0x00', body]));
}

/** `0x53 || rlp(14 fields)`; its keccak256 is the transaction hash. */
export function encodeSigned(t: Tx53): Hex {
  return concat([
    TX_TYPE_HEX,
    rlp([...unsignedFields(t), rlpInt(BigInt(t.yParity)), rlpInt(t.r), rlpInt(t.s)]),
  ]);
}

export function txHash(t: Tx53): Hex {
  return keccak256(encodeSigned(t));
}

export class Codec53Error extends Error {}

function expectBytes(v: unknown, what: string): Hex {
  if (typeof v !== 'string') throw new Codec53Error(`${what}: expected a byte string, got a list`);
  return v as Hex;
}

function strictInt(v: unknown, what: string): bigint {
  const h = expectBytes(v, what);
  const b = hexToBytes(h);
  if (b.length > 32) throw new Codec53Error(`${what}: integer longer than 32 bytes`);
  if (b.length > 0 && b[0] === 0) throw new Codec53Error(`${what}: non-canonical integer (leading zero byte)`);
  return b.length === 0 ? 0n : BigInt(h);
}

/**
 * Strict SHAPE decoder: wrong type byte, not exactly 14 fields, ill-typed field, a payer that is not 20
 * bytes or non-canonical RLP all throw. VALUE constraints (unsigned 64-bit bounds, fee ordering, zero
 * payer, signature range / low-s) are deliberately NOT enforced here: call `validateFields` for those,
 * and `parseEoaPayerData` for the EOA payer_data length (it depends on the payer's code, i.e. chain state).
 */
export function decodeSigned(raw: Hex): Tx53 {
  let bytes: Uint8Array;
  try {
    bytes = hexToBytes(raw);
  } catch (e) {
    throw new Codec53Error(`not valid hex: ${(e as Error).message}`);
  }
  if (bytes.length === 0 || bytes[0] !== TX_TYPE) throw new Codec53Error('not a type-0x53 payload (first byte is not 0x53)');
  let list: unknown;
  try {
    list = fromRlp(bytesToHex(bytes.slice(1)), 'hex');
  } catch (e) {
    throw new Codec53Error(`RLP decode failed: ${(e as Error).message}`);
  }
  if (!Array.isArray(list)) throw new Codec53Error('payload is not an RLP list');
  if (list.length !== FIELD_COUNT) throw new Codec53Error(`expected exactly ${FIELD_COUNT} fields, got ${list.length}`);
  const f = list as unknown[];
  const toRaw = expectBytes(f[5], 'to');
  const toLen = hexToBytes(toRaw).length;
  if (toLen !== 0 && toLen !== 20) throw new Codec53Error(`to: expected 0 or 20 bytes, got ${toLen}`);
  const payerRaw = expectBytes(f[9], 'payer');
  if (hexToBytes(payerRaw).length !== 20) throw new Codec53Error('payer: must be exactly 20 bytes');
  const al = f[8];
  if (!Array.isArray(al)) throw new Codec53Error('access_list: expected a list');
  const accessList: AccessItem[] = al.map((it, i) => {
    if (!Array.isArray(it) || it.length !== 2 || !Array.isArray(it[1])) throw new Codec53Error(`access_list[${i}]: malformed`);
    const addr = expectBytes(it[0], `access_list[${i}].address`);
    if (hexToBytes(addr).length !== 20) throw new Codec53Error(`access_list[${i}].address: must be 20 bytes`);
    const keys = (it[1] as unknown[]).map((k, j) => {
      const kk = expectBytes(k, `access_list[${i}].storageKeys[${j}]`);
      if (hexToBytes(kk).length !== 32) throw new Codec53Error(`access_list[${i}].storageKeys[${j}]: must be 32 bytes`);
      return kk;
    });
    return { address: addr as Address, storageKeys: keys };
  });
  const yParity = strictInt(f[11], 'y_parity');
  if (yParity !== 0n && yParity !== 1n) throw new Codec53Error('y_parity must be 0 or 1');
  const tx: Tx53 = {
    chainId: strictInt(f[0], 'chain_id'),
    nonce: strictInt(f[1], 'nonce'),
    maxPriorityFeePerGas: strictInt(f[2], 'max_priority_fee_per_gas'),
    maxFeePerGas: strictInt(f[3], 'max_fee_per_gas'),
    gasLimit: strictInt(f[4], 'gas_limit'),
    to: toLen === 0 ? null : (toRaw as Address),
    value: strictInt(f[6], 'value'),
    data: expectBytes(f[7], 'data'),
    accessList,
    payer: payerRaw as Address,
    payerData: expectBytes(f[10], 'payer_data'),
    yParity: Number(yParity) as 0 | 1,
    r: strictInt(f[12], 'r'),
    s: strictInt(f[13], 's'),
  };
  // Canonical-form check: the decoder must be the exact inverse of the encoder. This rejects
  // non-canonical RLP (over-long length prefixes, a single byte < 0x80 wrapped as a string, ...).
  if (encodeSigned(tx).toLowerCase() !== raw.toLowerCase()) {
    throw new Codec53Error('non-canonical encoding: re-encoding the decoded fields does not reproduce the input');
  }
  return tx;
}

/** Field constraints from the EIP's "Field constraints" and signature rules; returns every violation found. */
export function validateFields(t: Tx53): string[] {
  const v: string[] = [];
  for (const [k, x] of [
    ['chain_id', t.chainId],
    ['nonce', t.nonce],
    ['gas_limit', t.gasLimit],
    ['max_fee_per_gas', t.maxFeePerGas],
    ['max_priority_fee_per_gas', t.maxPriorityFeePerGas],
  ] as const) {
    if (x < 0n || x > U64_MAX) v.push(`${k} outside unsigned 64-bit bounds`);
  }
  if (t.maxPriorityFeePerGas > t.maxFeePerGas) v.push('max_priority_fee_per_gas exceeds max_fee_per_gas');
  if (/^0x0{40}$/i.test(t.payer)) v.push('payer is the zero address');
  if (t.yParity !== 0 && t.yParity !== 1) v.push('y_parity is not 0 or 1');
  if (t.r === 0n || t.r >= SECP256K1_N) v.push('r outside (0, n)');
  if (t.s === 0n || t.s >= SECP256K1_N) v.push('s outside (0, n)');
  else if (t.s > SECP256K1_HALF_N) v.push('s is in the upper half (EIP-2 low-s violated)');
  return v;
}

/** Recover the sender from `(y_parity, r, s)` over `sender_digest`. Lower-case address. */
export async function recoverSender(t: Tx53): Promise<Address> {
  const a = await recoverAddress({
    hash: senderDigest(t),
    signature: { r: toHex32(t.r), s: toHex32(t.s), yParity: t.yParity },
  });
  return a.toLowerCase() as Address;
}

const toHex32 = (n: bigint): Hex => `0x${n.toString(16).padStart(64, '0')}`;

/** EOA payer authorization: exactly 65 bytes `r || s || y_parity`. Throws otherwise. */
export function parseEoaPayerData(payerData: Hex): { r: bigint; s: bigint; yParity: 0 | 1 } {
  const b = hexToBytes(payerData);
  if (b.length !== 65) throw new Codec53Error(`EOA payer_data must be exactly 65 bytes, got ${b.length}`);
  const y = b[64]!;
  if (y !== 0 && y !== 1) throw new Codec53Error('EOA payer_data y_parity byte must be 0x00 or 0x01');
  const r = BigInt(bytesToHex(b.slice(0, 32)));
  const s = BigInt(bytesToHex(b.slice(32, 64)));
  if (r === 0n || r >= SECP256K1_N || s === 0n || s >= SECP256K1_N || s > SECP256K1_HALF_N) {
    throw new Codec53Error('EOA payer_data signature violates the ECDSA constraints (r, s in (0, n), low-s)');
  }
  return { r, s, yParity: y };
}

/** Recover the EOA payer from `payer_data` over `payer_digest(sender, ...)`. Lower-case address. */
export async function recoverEoaPayer(t: Tx53Unsigned, sender: Address): Promise<Address> {
  const sig = parseEoaPayerData(t.payerData);
  const a = await recoverAddress({
    hash: payerDigest({ ...t, sender }),
    signature: { r: toHex32(sig.r), s: toHex32(sig.s), yParity: sig.yParity },
  });
  return a.toLowerCase() as Address;
}

/** Sign `sender_digest` with a private key (used by `prove --broadcast`; never called by read-only paths). */
export async function signSender(u: Tx53Unsigned, privateKey: Hex): Promise<Tx53> {
  const sig = await sign({ hash: senderDigest(u), privateKey });
  return { ...u, yParity: (sig.yParity ?? (sig.v === 28n ? 1 : 0)) as 0 | 1, r: BigInt(sig.r), s: BigInt(sig.s) };
}

/** Produce the 65-byte `r || s || y_parity` payer authorization for an EOA payer. */
export async function signEoaPayerData(
  p: Parameters<typeof payerDigest>[0],
  payerPrivateKey: Hex,
): Promise<Hex> {
  const sig = await sign({ hash: payerDigest(p), privateKey: payerPrivateKey });
  const y = sig.yParity ?? (sig.v === 28n ? 1 : 0);
  return concat([toHex32(BigInt(sig.r)), toHex32(BigInt(sig.s)), y === 1 ? '0x01' : '0x00']);
}

/* ------------------------------------------------------------------ RPC bridge */

/** The shape `eth_getTransactionByHash` / `eth_getBlockByNumber(full)` return for a 0x53 tx on Atlantic. */
export interface RpcTx53 {
  type?: string;
  hash?: string;
  from?: string;
  chainId?: string;
  nonce?: string;
  maxPriorityFeePerGas?: string;
  maxFeePerGas?: string;
  gas?: string;
  to?: string | null;
  value?: string;
  input?: string;
  accessList?: { address: string; storageKeys?: string[] }[];
  payer?: string;
  payerData?: string;
  v?: string;
  r?: string;
  s?: string;
  [k: string]: unknown;
}

/** Fields of the RPC object that the signed payload needs; an absent one makes the identity UNOBSERVABLE. */
export const REQUIRED_RPC_FIELDS = [
  'chainId', 'nonce', 'maxPriorityFeePerGas', 'maxFeePerGas', 'gas', 'value', 'input',
  'accessList', 'payer', 'payerData', 'v', 'r', 's',
] as const;

export function missingRpcFields(j: RpcTx53): string[] {
  const missing: string[] = REQUIRED_RPC_FIELDS.filter((k) => j[k] === undefined || j[k] === null);
  if (j.to === undefined) missing.push('to');
  return missing;
}

const QTY = /^0x(0|[1-9a-f][0-9a-f]*)$/i;
function qty(v: unknown, what: string): bigint {
  if (typeof v !== 'string' || !QTY.test(v)) throw new Codec53Error(`${what}: not a minimal 0x-hex quantity (${String(v)})`);
  return BigInt(v);
}

/** Rebuild the signed payload from an RPC transaction object. Throws if a signed field is absent or malformed. */
export function fromRpcTx(j: RpcTx53): Tx53 {
  if (j.type !== undefined && j.type.toLowerCase() !== '0x53') throw new Codec53Error(`not a 0x53 tx (type ${j.type})`);
  const missing = missingRpcFields(j);
  if (missing.length) throw new Codec53Error(`RPC object omits signed field(s): ${missing.join(', ')}`);
  const yp = qty(j.v, 'v');
  if (yp !== 0n && yp !== 1n) throw new Codec53Error(`v is not a y-parity bit: ${j.v}`);
  return {
    chainId: qty(j.chainId, 'chainId'),
    nonce: qty(j.nonce, 'nonce'),
    maxPriorityFeePerGas: qty(j.maxPriorityFeePerGas, 'maxPriorityFeePerGas'),
    maxFeePerGas: qty(j.maxFeePerGas, 'maxFeePerGas'),
    gasLimit: qty(j.gas, 'gas'),
    to: j.to ? (j.to.toLowerCase() as Address) : null,
    value: qty(j.value, 'value'),
    data: (j.input as Hex),
    accessList: (j.accessList as NonNullable<RpcTx53['accessList']>).map((i) => ({
      address: i.address.toLowerCase() as Address,
      storageKeys: (i.storageKeys ?? []).map((k) => k.toLowerCase() as Hex),
    })),
    payer: (j.payer as string).toLowerCase() as Address,
    payerData: j.payerData as Hex,
    yParity: Number(yp) as 0 | 1,
    r: qty(j.r, 'r'),
    s: qty(j.s, 's'),
  };
}

export type IdentityTier = 'VERIFIED' | 'UNOBSERVABLE';
export interface IdentityResult {
  tier: IdentityTier;
  computedHash: Hex | null;
  recoveredSender: Address | null;
  hashMatches: boolean | null;
  senderMatches: boolean | null;
  /**
   * EIP field-constraint violations of the re-derived payload (`validateFields`). VERIFIED means ONLY
   * "the hash and the sender re-derive from the RPC's own field values"; it does not mean the transaction
   * satisfies the EIP's value constraints, which is what this list reports.
   */
  constraintViolations: string[];
  /** why the tier is UNOBSERVABLE (names the field when the RPC omitted one) */
  reason?: string;
}

/**
 * Re-derive a transaction's hash and sender from the RPC's own field values and compare them with the
 * hash and `from` the RPC reported. VERIFIED only when both match; UNOBSERVABLE (never a guess) when
 * the RPC omits a signed field or normalizes one so the re-derivation cannot reproduce its hash.
 */
export async function verifyRpcIdentity(j: RpcTx53): Promise<IdentityResult> {
  const missing = missingRpcFields(j);
  if (missing.length) {
    return { tier: 'UNOBSERVABLE', computedHash: null, recoveredSender: null, hashMatches: null, senderMatches: null, constraintViolations: [],
      reason: `RPC omits signed field(s): ${missing.join(', ')}` };
  }
  let tx: Tx53;
  try {
    tx = fromRpcTx(j);
  } catch (e) {
    return { tier: 'UNOBSERVABLE', computedHash: null, recoveredSender: null, hashMatches: null, senderMatches: null, constraintViolations: [],
      reason: (e as Error).message };
  }
  const computedHash = txHash(tx);
  let recoveredSender: Address | null = null;
  try {
    recoveredSender = await recoverSender(tx);
  } catch {
    /* unrecoverable signature */
  }
  const hashMatches = j.hash ? computedHash.toLowerCase() === j.hash.toLowerCase() : null;
  const senderMatches = j.from && recoveredSender ? recoveredSender === j.from.toLowerCase() : null;
  const ok = hashMatches === true && senderMatches === true;
  let reason: string | undefined;
  if (!ok) {
    reason = hashMatches === null || senderMatches === null
      ? `RPC omitted ${[hashMatches === null ? 'hash' : '', senderMatches === null ? 'from (or the signature is unrecoverable)' : ''].filter(Boolean).join(' and ')}, so nothing can be compared`
      : 'the re-derived hash or sender differs from what the RPC reports (a signed field may be normalized by the RPC; which one cannot be told from the response alone)';
  }
  return {
    tier: ok ? 'VERIFIED' : 'UNOBSERVABLE',
    computedHash,
    recoveredSender,
    hashMatches,
    senderMatches,
    constraintViolations: validateFields(tx),
    ...(reason ? { reason } : {}),
  };
}
