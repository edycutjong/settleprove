# Fee attribution on Pharos type-0x53 sponsored transactions

Who pays for a sponsored transaction, how much quota it debits, and why those two numbers differ. Every number in the worked example is a real Atlantic transaction, printed by `node dist/cli.js audit --tx <hash> --replay evidence/rpc-cache` (the ratios are derived from two printed numbers).

## The three parties and the three books

| party | what it holds | read with |
|---|---|---|
| sender | native balance, plus a per-sender quota at the sponsor (`remainingBudgetWei`) | `eth_getBalance`, `remainingBudgetWei(sender)` at a pinned block |
| sponsor (ChallengeSponsor) | decides per tx (`willPay`), emits `QuotaReserved(sender, nonce, reservedWei, remainingWei)` | the receipt's logs |
| SponsorRegistry vault | the sponsor's funded balance, charged when the tx settles | `lockedBalanceOf(sponsor)` at N-1 and N |

`audit` keeps three books per block and compares them to the receipts:

1. **Vault book.** `lockedBalanceOf` at N-1 minus at N ("charged") against the sum of `gasUsed x effectiveGasPrice` of the approved sponsored txs in N ("owed"). Per-block verdict: `MATCHED` (equal), `PARTIAL_DEBIT` (the vault was drained: charged equals its whole prior balance, which is less than owed; the EIP's short-vault rule), `NOT_RECONCILABLE` (another tx in the block may write the vault, so no claim), `UNEXPLAINED` (none of those; printed at once, headlined only after `scripts/recompute-block.mjs` agrees).
2. **Budget book.** The sender's `remainingBudgetWei` at N-1 minus at N against the `reservedWei` of its `QuotaReserved` logs in N.
3. **Sender book.** The sender's native balance at N-1 and N against its own sender-paid fees (solved against both `gasUsed x price` and `gasLimit x price`, whichever closes the equation) and the value of its status-1 txs.

## Reservation versus settlement

At inclusion the sponsor reserves `gasLimit x maxFeePerGas` of the sender's quota. The vault is charged, in the same block, `gasUsed x effectiveGasPrice`. The first is sized by what the sender signed; the second is what the execution used at the block's price. The quota is debited by the first: in this run the difference was still debited at block N and in the post-run snapshot (block 34,483,732), and the tool did not watch for a later refund. Only the second leaves the vault.

Worked example, the same `run(1)` call sent twice by one account (blocks 34,483,724 and 34,483,730):

| | T3, kit-default sizing | T4, `settleprove size` output |
|---|---|---|
| `gasLimit x maxFeePerGas` | 53,477 x 10 gwei | 37,693 x 2 gwei |
| quota reserved | 534,770,000,000,000 wei | 75,386,000,000,000 wei |
| `gasUsed x effectiveGasPrice` | 34,266 x 1 gwei = 34,266,000,000,000 wei | 34,266 x 1 gwei = 34,266,000,000,000 wei |
| reserved / settled | 15.6x | 2.2x |

Same call, same gas settled, 7.1x less quota debited. (`size` also checks its choice with the sponsor's own `checkPayment`, which approves both.)

## The five per-tx verdicts

| verdict | what happened | who paid | quota |
|---|---|---|---|
| `SPONSORED_OK` | approved, status 1 | vault, `gasUsed x price` | reserved |
| `APPROVED_TARGET_REVERTED` | approved, the target call reverted (status 0) | vault, `gasUsed x price` | reserved (a revert does not refund it, as observed at block N and the post-run snapshot) |
| `DECLINED_SENDER_PAID` | names the sponsor as payer, not approved: no `QuotaReserved`, included, status 0 | the sender, measured by its balance equation | none |
| `RESERVED_WITHOUT_SPONSORED_TX` | a non-0x53 tx whose receipt carries a `QuotaReserved` from the sponsor (in every observed case a plain tx that called the sponsor directly) | the sender pays its own gas | reserved; in the 4 blocks observed (3 in the pinned window, 1 own run) the vault was not charged for it |
| `UNRESOLVED` | the evidence does not decide (missing receipt, a log that does not match the tx) | not claimed | not claimed |

Every row also carries an evidence tier: `VERIFIED` (observed directly: receipt fee price, closed balance equation), `INFERRED` (concluded from the absence of a log or a computed price), `UNOBSERVABLE` (the node did not return what the claim needs). A tier is never a probability.

## Identity

`audit --tx` re-derives the transaction hash and the sender from the RPC's own field values (its own type-0x53 encoder and decoder, field order, integer encoding and the sender and payer digests, on viem's RLP, keccak256 and secp256k1 sign/recover primitives; anchored to the EIP's test vector and to seven real Atlantic hashes cross-checked with `cast to-rlp` and `cast keccak`, `evidence/cast-crosscheck.json`). Tier `VERIFIED` means exactly that: the re-derived hash and sender equal what the node reported. It does not mean the tx satisfies every EIP value constraint (those are reported separately), if the RPC omits a signed field the tier is `UNOBSERVABLE` and the field is named, and if the re-derived hash or sender differs from what the RPC reports (for example a normalized field) the tier is `UNOBSERVABLE` and the reason says a signed field may be normalized, without saying which.

## What this does not tell you

- Whether the sponsor's policy was right. `willPay` is a contract the sponsor wrote; `audit` reports what it did.
- Anything about a block the node no longer serves state for (the verdict says so: basis `RECEIPT_ONLY` or `UNOBSERVABLE`).
- Mainnet. Atlantic Testnet, one RPC endpoint (its `web3_clientVersion`, stamped in `SUBMISSION_PROOF.md`, reads `portal/1.0.0`, which may be a gateway in front of the node, so the node version is not known).
