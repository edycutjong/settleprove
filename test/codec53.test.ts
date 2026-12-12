import { readFileSync, readdirSync } from 'node:fs';
import { describe, it, expect } from 'vitest';
import { keccak256, toHex, concat } from 'viem';
import type { Hex } from 'viem';
import {
  Codec53Error, decodeSigned, encodeSigned, fromRpcTx, parseEoaPayerData, payerDigest, recoverEoaPayer,
  recoverSender, rlpInt, senderDigest, signEoaPayerData, signSender, txHash, validateFields,
  verifyRpcIdentity, SECP256K1_N,
} from '../src/codec53.js';
import type { Tx53, Tx53Unsigned } from '../src/codec53.js';

const V = JSON.parse(readFileSync(new URL('../fixtures/eip-vector.json', import.meta.url), 'utf8'));
const vectorUnsigned = (): Tx53Unsigned => ({
  chainId: BigInt(V.chain_id), nonce: BigInt(V.nonce), maxPriorityFeePerGas: BigInt(V.max_priority_fee_per_gas),
  maxFeePerGas: BigInt(V.max_fee_per_gas), gasLimit: BigInt(V.gas_limit), to: null, value: BigInt(V.value),
  data: V.data, accessList: [], payer: V.payer, payerData: V.payer_data,
});

describe('anchor 1: the EIP known-answer vector', () => {
  it('sender_digest matches', () => expect(senderDigest(vectorUnsigned())).toBe(V.sender_digest));
  it('payer_digest matches', () =>
    expect(payerDigest({ ...vectorUnsigned(), sender: V.sender })).toBe(V.payer_digest));
  it('decodes the published signed_transaction and re-encodes it byte for byte', () => {
    const tx = decodeSigned(V.signed_transaction);
    expect(tx.chainId).toBe(1337n);
    expect(tx.to).toBeNull();
    expect(tx.payer).toBe(V.payer);
    expect(encodeSigned(tx)).toBe(V.signed_transaction);
  });
  it('transaction_hash matches', () => expect(txHash(decodeSigned(V.signed_transaction))).toBe(V.transaction_hash));
  it('recovers the sender from (y_parity, r, s)', async () =>
    expect(await recoverSender(decodeSigned(V.signed_transaction))).toBe(V.sender));
  it('recovers the EOA payer from payer_data', async () =>
    expect(await recoverEoaPayer(decodeSigned(V.signed_transaction), V.sender)).toBe(V.payer));
  it('builds the same signed bytes from the individual fields (no decoder in the loop)', () => {
    const d = decodeSigned(V.signed_transaction);
    const tx: Tx53 = { ...vectorUnsigned(), yParity: d.yParity, r: d.r, s: d.s };
    expect(encodeSigned(tx)).toBe(V.signed_transaction);
  });
  it('the vector passes the field constraints', () => expect(validateFields(decodeSigned(V.signed_transaction))).toEqual([]));
});

describe('EIP test cases 3, 4, 8, 9 (properties of the digests and the decoder)', () => {
  const u = vectorUnsigned();
  const sender = V.sender as `0x${string}`;
  it('payer_digest changes with chain_id, sender, nonce, either fee, gas_limit', () => {
    const base = payerDigest({ ...u, sender });
    expect(payerDigest({ ...u, sender, chainId: 1n })).not.toBe(base);
    expect(payerDigest({ ...u, sender: '0x0000000000000000000000000000000000000001' })).not.toBe(base);
    expect(payerDigest({ ...u, sender, nonce: 1n })).not.toBe(base);
    expect(payerDigest({ ...u, sender, maxFeePerGas: 11n })).not.toBe(base);
    expect(payerDigest({ ...u, sender, maxPriorityFeePerGas: 2n })).not.toBe(base);
    expect(payerDigest({ ...u, sender, gasLimit: 50001n })).not.toBe(base);
  });
  it('changing only to/value/data/access_list leaves payer_digest unchanged but changes sender_digest', () => {
    const base = payerDigest({ ...u, sender });
    const sd = senderDigest(u);
    for (const v of [
      { to: '0x00000000000000000000000000000000000000aa' as const },
      { value: 1n },
      { data: '0x6001' as Hex },
      { accessList: [{ address: '0x00000000000000000000000000000000000000bb' as const, storageKeys: [] }] },
    ]) {
      const m = { ...u, ...v };
      expect(payerDigest({ ...m, sender })).toBe(base);
      expect(senderDigest(m)).not.toBe(sd);
    }
  });
  it('the sender signature commits to payer and payer_data', () => {
    const sd = senderDigest(u);
    expect(senderDigest({ ...u, payer: '0x0000000000000000000000000000000000000002' })).not.toBe(sd);
    expect(senderDigest({ ...u, payerData: '0x' })).not.toBe(sd);
  });
  it('domain separation: the payer preimage carries the extra 0x00 byte', () => {
    expect(senderDigest(u)).not.toBe(payerDigest({ ...u, sender }));
    const noMagic = keccak256(concat(['0x53', '0xc0']));
    expect(noMagic).not.toBe(keccak256(concat(['0x53', '0x00', '0xc0'])));
  });
  it('a payer_data length other than 65 fails EOA authorization', () => {
    expect(() => parseEoaPayerData('0x' + '11'.repeat(64) as Hex)).toThrow(Codec53Error);
    expect(() => parseEoaPayerData('0x' + '11'.repeat(66) as Hex)).toThrow(Codec53Error);
    expect(() => parseEoaPayerData('0x')).toThrow(Codec53Error);
    expect(parseEoaPayerData(V.payer_data).yParity).toBe(0);
  });
  it('rejects payloads with 13 or 15 fields', () => {
    const body = V.signed_transaction.slice(4); // strip 0x53
    // rebuild from the decoded list with one field dropped / added
    const d = decodeSigned(V.signed_transaction);
    const f = [rlpInt(d.chainId), rlpInt(d.nonce), rlpInt(d.maxPriorityFeePerGas), rlpInt(d.maxFeePerGas), rlpInt(d.gasLimit),
      '0x', '0x', d.data, [], d.payer, d.payerData, '0x01', rlpInt(d.r), rlpInt(d.s)];
    expect(body.length).toBeGreaterThan(10);
    const enc = (l: unknown[]) => concat(['0x53', toRlpLocal(l)]);
    expect(() => decodeSigned(enc(f.slice(0, 13)))).toThrow(/exactly 14 fields/);
    expect(() => decodeSigned(enc([...f, '0x']))).toThrow(/exactly 14 fields/);
    expect(() => decodeSigned(enc(f))).not.toThrow();
  });
  it('rejects a zero or short payer', () => {
    expect(validateFields({ ...decodeSigned(V.signed_transaction), payer: '0x0000000000000000000000000000000000000000' }))
      .toContain('payer is the zero address');
    const d = decodeSigned(V.signed_transaction);
    const f = [rlpInt(d.chainId), rlpInt(d.nonce), rlpInt(d.maxPriorityFeePerGas), rlpInt(d.maxFeePerGas), rlpInt(d.gasLimit),
      '0x', '0x', d.data, [], '0x1563915e', d.payerData, '0x', rlpInt(d.r), rlpInt(d.s)];
    expect(() => decodeSigned(concat(['0x53', toRlpLocal(f)]))).toThrow(/payer: must be exactly 20 bytes/);
  });
  it('enforces unsigned 64-bit bounds and fee ordering', () => {
    const d = decodeSigned(V.signed_transaction);
    expect(validateFields({ ...d, nonce: 1n << 64n })).toContain('nonce outside unsigned 64-bit bounds');
    expect(validateFields({ ...d, maxPriorityFeePerGas: 11n })).toContain('max_priority_fee_per_gas exceeds max_fee_per_gas');
  });
  it('enforces signature constraints (low-s, r/s range, y_parity)', () => {
    const d = decodeSigned(V.signed_transaction);
    expect(validateFields({ ...d, s: SECP256K1_N - 1n })).toContain('s is in the upper half (EIP-2 low-s violated)');
    expect(validateFields({ ...d, r: 0n })).toContain('r outside (0, n)');
    expect(validateFields({ ...d, s: SECP256K1_N })).toContain('s outside (0, n)');
  });
  it('rejects a wrong type byte, trailing garbage and non-canonical integers', () => {
    expect(() => decodeSigned(('0x02' + V.signed_transaction.slice(4)) as Hex)).toThrow(/not a type-0x53/);
    expect(() => decodeSigned((V.signed_transaction + '00') as Hex)).toThrow(Codec53Error);
    const d = decodeSigned(V.signed_transaction);
    const f = ['0x0539', '0x00', '0x01', '0x0a', rlpInt(d.gasLimit), '0x', '0x', d.data, [], d.payer, d.payerData, '0x01', rlpInt(d.r), rlpInt(d.s)];
    expect(() => decodeSigned(concat(['0x53', toRlpLocal(f)]))).toThrow(/non-canonical integer/);
  });
});

import { toRlp } from 'viem';
function toRlpLocal(l: unknown[]): Hex { return toRlp(l as never); }

describe('signing round trips (synthetic key derived in-test, never a real wallet)', () => {
  const key = keccak256(toHex('settleprove-test-only-sender-key')) as Hex;
  const payerKey = keccak256(toHex('settleprove-test-only-payer-key')) as Hex;
  it('signSender -> recoverSender; encode -> decode is the identity', async () => {
    const u: Tx53Unsigned = { ...vectorUnsigned(), chainId: 688689n, nonce: 7n, to: '0x8c8bd92385a2945b1c9dc3e6e33b4b24e09c0983', data: '0xa444f5e90000000000000000000000000000000000000000000000000000000000000001',
      maxFeePerGas: 1_000_000_000n, maxPriorityFeePerGas: 0n, gasLimit: 41_000n, payerData: '0x' };
    const tx = await signSender(u, key);
    expect(validateFields(tx)).toEqual([]);
    const { privateKeyToAddress } = await import('viem/accounts');
    expect(await recoverSender(tx)).toBe(privateKeyToAddress(key).toLowerCase());
    expect(decodeSigned(encodeSigned(tx))).toEqual({ ...tx, payer: tx.payer.toLowerCase(), to: tx.to!.toLowerCase() });
  });
  it('EOA payer_data produced by signEoaPayerData is 65 bytes and recovers to the payer', async () => {
    const { privateKeyToAddress } = await import('viem/accounts');
    const sender = privateKeyToAddress(key).toLowerCase() as Hex;
    const u: Tx53Unsigned = { ...vectorUnsigned(), payer: privateKeyToAddress(payerKey) };
    const pd = await signEoaPayerData({ ...u, sender: sender as `0x${string}` }, payerKey);
    expect((pd.length - 2) / 2).toBe(65);
    const full = await signSender({ ...u, payerData: pd }, key);
    expect(await recoverEoaPayer(full, sender as `0x${string}`)).toBe(privateKeyToAddress(payerKey).toLowerCase());
  });
});

describe('anchor 2: real Atlantic type-0x53 transactions (captured eth_getTransactionByHash responses)', () => {
  const dir = new URL('../fixtures/', import.meta.url);
  const files = readdirSync(dir).filter((f) => /^tx-[0-9a-f]{8}\.rpc\.json$/.test(f));
  it('has at least 3 real fixtures', () => expect(files.length).toBeGreaterThanOrEqual(3));
  for (const f of files) {
    const fx = JSON.parse(readFileSync(new URL(f, dir), 'utf8'));
    const j = fx.response.result;
    it(`${f}: re-derived hash equals the chain's hash, sender equals from`, async () => {
      const tx = fromRpcTx(j);
      expect(txHash(tx)).toBe(j.hash);
      expect(await recoverSender(tx)).toBe(j.from);
      expect(validateFields(tx)).toEqual([]);
      expect(tx.payerData).toBe('0x'); // contract-payer path: payer_data is empty
      expect(decodeSigned(encodeSigned(tx))).toEqual(tx);
      const id = await verifyRpcIdentity(j);
      expect(id.tier).toBe('VERIFIED');
    });
  }
});

describe('audit --tx identity tiers', () => {
  const j = JSON.parse(readFileSync(new URL('../fixtures/tx-62cbe53c.rpc.json', import.meta.url), 'utf8')).response.result;
  it('VERIFIED when hash and sender re-derive', async () => expect((await verifyRpcIdentity(j)).tier).toBe('VERIFIED'));
  it('UNOBSERVABLE naming the field when the RPC omits a signed field', async () => {
    const { payerData: _omit, ...rest } = j;
    const r = await verifyRpcIdentity(rest);
    expect(r.tier).toBe('UNOBSERVABLE');
    expect(r.reason).toContain('payerData');
  });
  it('UNOBSERVABLE (never VERIFIED) when a field is normalized so the hash no longer reproduces', async () => {
    const r = await verifyRpcIdentity({ ...j, maxFeePerGas: '0x2540be401' });
    expect(r.tier).toBe('UNOBSERVABLE');
    expect(r.hashMatches).toBe(false);
  });
  it('UNOBSERVABLE when the reported from differs from the recovered sender', async () => {
    const r = await verifyRpcIdentity({ ...j, from: '0x0000000000000000000000000000000000000001' });
    expect(r.tier).toBe('UNOBSERVABLE');
    expect(r.senderMatches).toBe(false);
  });
});

describe('rlpInt', () => {
  it('zero is the empty string and integers are minimal', () => {
    expect(rlpInt(0n)).toBe('0x');
    expect(rlpInt(1n)).toBe('0x01');
    expect(rlpInt(0x100n)).toBe('0x0100');
    expect(rlpInt(1337n)).toBe('0x0539');
    expect(() => rlpInt(-1n)).toThrow();
  });
});
