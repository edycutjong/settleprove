# SUBMISSION_PROOF

Boundary evidence for the Pharos Build Gasless bounty (Track 2, SettleProve). Rendered by `node dist/cli.js prove --proof evidence`; every row below is re-read from the chain and re-classified by the same engine as `audit` (hash and sender re-derived from the RPC's own fields). The explorer links are convenience permalinks (a client-rendered page): the evidence is the RPC response, retained in `evidence/rpc-cache/` and replayable offline.

## Headline

**Same call, same 34_266_000_000_000 wei settled: 534_770_000_000_000 wei of quota debited (tx 0x1dd67d81, gas limit 53477 x fee cap 10_000_000_000 wei) versus 75_386_000_000_000 wei (tx 0xcb7d98f3, 37693 x 2_000_000_000 wei): 7.1x less quota for the same work.** Both transactions are in the table below; `audit --tx` prints the same pair for any two hashes you give it, and `size` is the command that picks the smaller sizing.

## Stamp

| field | value |
|---|---|
| web3_clientVersion (as reported by the RPC endpoint at generation time; the endpoint may be a gateway in front of the node) | portal/1.0.0 |
| head block when generated | 34545025 |
| generated (the boundary txs were included earlier: see their blocks below) | 2026-12-13T06:23:07.836Z |
| stamp provenance | LIVE read at generation time |
| row provenance | LIVE |

_Everything below this table is byte-identical between a LIVE render and a REPLAY render; only the stamp rows differ._

| fixed fact | value |
|---|---|
| chain | Pharos Atlantic Testnet, chain id 688689 |
| sponsor under test | ChallengeSponsor `0xfa219F1493D5ee63cEbC266327E40F0A299D431B` |
| target (reference app) | `0x8C8bd92385A2945b1C9Dc3e6E33b4b24E09c0983` |
| account A | `0xcdE6760ad0b4fF52Bcf626A35299C6808d935E57` |
| account B (the control) | `0x3C7f88Bd88b7b0e52AdcCa7AA15c62bBD23c9910` |
| plan.json sha256 (frozen before the first send: see the gate below) | `f81a58f089abb301795fb77b95fa7e7626361b2bb78f03a81d5a307699081f64` (matches the send ledger) |
| plan frozen at | 2026-12-12T09:40:31.139Z |

## Gates

| gate | result | detail |
|---|---|---|
| frozen plan.json matches the ledger sha256 | PASS | f81a58f089abb301795fb77b95fa7e7626361b2bb78f03a81d5a307699081f64 |
| the plan's recorded freeze time precedes the first own tx (a consistency check of two clocks, not independent proof) | PASS | plan frozen 2026-12-12T09:40:31.139Z (local clock) before block 34483699 at 2026-12-12T09:40:34.000Z (chain clock) |
| the run was not stopped by a systemic sponsor error | PASS | not blocked |
| Account B control tx: sponsored, included, status 1 | PASS | T0 0xa4075c6a1f2d0089d44d5c71cbe90d308795e9d721eab625da415cdb76341185 |
| >= 2 boundary cases with confirmed receipts (T1 and T6 are the guaranteed pair; an included T2/T5 decline also counts) | PASS | T1=APPROVED_TARGET_REVERTED, T6=RESERVED_WITHOUT_SPONSORED_TX, T2=DECLINED_SENDER_PAID, T5=DECLINED_SENDER_PAID |
| every own block reconciles (MATCHED) or is explained | PASS | 34483699:MATCHED 34483704:MATCHED 34483709:MATCHED 34483714:MATCHED 34483719:MATCHED 34483724:MATCHED 34483730:MATCHED |
| every recorded tx matches the frozen expectation | PASS | 7/7 |
| no replay misses | PASS | 0 |

## Transactions

| id | acct | call | verdict | as planned | block | tier / identity | reserved wei | fee obligation wei | sender charge wei | tx |
|---|---|---|---|---|---|---|---|---|---|---|
| T0 | B | B control: run(1) sized by `size` | SPONSORED_OK | yes | 34483699 | VERIFIED / VERIFIED | 75_386_000_000_000 | 34_266_000_000_000 | n/a | [`0xa4075c6a1f`](https://atlantic.pharosscan.xyz/tx/0xa4075c6a1f2d0089d44d5c71cbe90d308795e9d721eab625da415cdb76341185) |
| T1 | A | A run(0): approved, target reverts | APPROVED_TARGET_REVERTED | yes | 34483704 | VERIFIED / VERIFIED | 75_386_000_000_000 | 34_233_000_000_000 | n/a | [`0x3e3c74016c`](https://atlantic.pharosscan.xyz/tx/0x3e3c74016c1b27f8f444fdf3b98b69f4ce605717f7c532dff300ae3a4d862a12) |
| T6 | A | A direct willPay (self-paid, type 0x2) | RESERVED_WITHOUT_SPONSORED_TX | yes | 34483709 | VERIFIED / VERIFIED | 21_000_000_000_000 | n/a | 36_853_000_000_000 | [`0x24f7c818e9`](https://atlantic.pharosscan.xyz/tx/0x24f7c818e914c5fe8efd3e4c9725135249b97e6e09be322a88bbab81e6038833) |
| T2 | A | A run(1) with value 1 | DECLINED_SENDER_PAID | yes | 34483714 | VERIFIED / VERIFIED | n/a | n/a | 27_399_000_000_000 | [`0xfbb7e9aa58`](https://atlantic.pharosscan.xyz/tx/0xfbb7e9aa58226cbf9f88b49318d0a1adb8876a0c5b1377754ef70a8278bdf5a9) |
| T5 | A | A ping() (selector not allowed) | DECLINED_SENDER_PAID | yes | 34483719 | VERIFIED / VERIFIED | n/a | n/a | 27_983_000_000_000 | [`0x19c0abc7d0`](https://atlantic.pharosscan.xyz/tx/0x19c0abc7d03257ac7c2beed92022cf3b02b657969b896a125edb7d7ef04a123e) |
| T3 | A | A run(1) at kit-default sizing (optional) | SPONSORED_OK | yes | 34483724 | VERIFIED / VERIFIED | 534_770_000_000_000 | 34_266_000_000_000 | n/a | [`0x1dd67d8163`](https://atlantic.pharosscan.xyz/tx/0x1dd67d816308961aca3fdcdf2b371b6a2c86f2d081bbb5c5013aad1751a5c417) |
| T4 | A | A run(1) at `size` output (optional) | SPONSORED_OK | yes | 34483730 | VERIFIED / VERIFIED | 75_386_000_000_000 | 34_266_000_000_000 | n/a | [`0xcb7d98f365`](https://atlantic.pharosscan.xyz/tx/0xcb7d98f3657dac3b35e24c697c41bd42bdde3043b9e89fcee62fcab346012f65) |

Full hashes:

- T0: `0xa4075c6a1f2d0089d44d5c71cbe90d308795e9d721eab625da415cdb76341185`
- T1: `0x3e3c74016c1b27f8f444fdf3b98b69f4ce605717f7c532dff300ae3a4d862a12`
- T6: `0x24f7c818e914c5fe8efd3e4c9725135249b97e6e09be322a88bbab81e6038833`
- T2: `0xfbb7e9aa58226cbf9f88b49318d0a1adb8876a0c5b1377754ef70a8278bdf5a9`
- T5: `0x19c0abc7d03257ac7c2beed92022cf3b02b657969b896a125edb7d7ef04a123e`
- T3: `0x1dd67d816308961aca3fdcdf2b371b6a2c86f2d081bbb5c5013aad1751a5c417`
- T4: `0xcb7d98f3657dac3b35e24c697c41bd42bdde3043b9e89fcee62fcab346012f65`

## Fee attribution, per transaction

_Generated by `audit --tx` (the same text a reviewer gets for any hash)._

### T0 SPONSORED_OK

Tx 0xa4075c6a is a type 0x53 transaction from 0x3c7f...9910, included in block 34483699 at index 0 with receipt status 1 (success).

Who paid: the sponsor 0xfa21...431b is the fee payer (the tx's payer field names it and a QuotaReserved log from it carries this sender and nonce). The sender 0x3c7f...9910 paid no fee: its native balance moved 0 wei across the block.

Quota debited: 75_386_000_000_000 wei, the reservation (QuotaReserved.reservedWei); gasLimit 37693 x maxFeePerGas 2_000_000_000 wei = 75_386_000_000_000 wei, which equals the reservation. The sender's remaining budget at the sponsor read 10_000_000_000_000_000 wei at block 34483698 and 9_924_614_000_000_000 wei at block 34483699, a drop of 75_386_000_000_000 wei, equal to everything this sender reserved in the block.

Fee obligation: gasUsed 34266 x effectiveGasPrice 1_000_000_000 wei (receipt) = 34_266_000_000_000 wei, so 2.2x as much quota was debited as the vault was charged. Only the obligation leaves the vault; the quota is debited the reservation (the 41_120_000_000_000 wei difference is not credited back by block 34483699).

Vault: the sponsor's SponsorRegistry balance (lockedBalanceOf) read 409_994_553_489_000_000_000 wei at block 34483698 and 409_994_519_223_000_000_000 wei at block 34483699, so the block charged 34_266_000_000_000 wei against 34_266_000_000_000 wei owed by its sponsored txs: block verdict MATCHED (the vault paid exactly what the receipts say it owed, no registry write seen in the block).

### T1 APPROVED_TARGET_REVERTED

Tx 0x3e3c7401 is a type 0x53 transaction from 0xcde6...5e57, included in block 34483704 at index 0 with receipt status 0 (reverted).

Who paid: the sponsor 0xfa21...431b is the fee payer (the tx's payer field names it and a QuotaReserved log from it carries this sender and nonce). The target call reverted, but the sponsor had approved the tx, so it still reserved quota and the vault still owes the fee. The sender 0xcde6...5e57 paid no fee: its native balance moved 0 wei across the block.

Quota debited: 75_386_000_000_000 wei, the reservation (QuotaReserved.reservedWei); gasLimit 37693 x maxFeePerGas 2_000_000_000 wei = 75_386_000_000_000 wei, which equals the reservation. The sender's remaining budget at the sponsor read 20_000_000_000_000_000 wei at block 34483703 and 19_924_614_000_000_000 wei at block 34483704, a drop of 75_386_000_000_000 wei, equal to everything this sender reserved in the block.

Fee obligation: gasUsed 34233 x effectiveGasPrice 1_000_000_000 wei (receipt) = 34_233_000_000_000 wei, so 2.2x as much quota was debited as the vault was charged. Only the obligation leaves the vault; the quota is debited the reservation (the 41_153_000_000_000 wei difference is not credited back by block 34483704).

Vault: the sponsor's SponsorRegistry balance (lockedBalanceOf) read 409_994_519_223_000_000_000 wei at block 34483703 and 409_994_484_990_000_000_000 wei at block 34483704, so the block charged 34_233_000_000_000 wei against 34_233_000_000_000 wei owed by its sponsored txs: block verdict MATCHED (the vault paid exactly what the receipts say it owed, no registry write seen in the block).

### T6 RESERVED_WITHOUT_SPONSORED_TX

Tx 0x24f7c818 is a type 0x2 transaction from 0xcde6...5e57, included in block 34483709 at index 0 with receipt status 1 (success).

Who paid: the sender 0xcde6...5e57 paid the gas of this plain transaction. It called the sponsor directly, and a QuotaReserved log from the sponsor shows 21_000_000_000_000 wei of the sender's budget reserved without any sponsored transaction behind it, so there is no fee obligation and the vault is not charged for it. The sender's own gas charge was measured at 36_853_000_000_000 wei (gasUsed x 1_000_000_000 wei).

Quota debited: 21_000_000_000_000 wei. The sender's remaining budget at the sponsor read 19_924_614_000_000_000 wei at block 34483708 and 19_903_614_000_000_000 wei at block 34483709, a drop of 21_000_000_000_000 wei, equal to everything this sender reserved in the block.

Vault: no sponsored tx settles against this reservation in this block. For the block as a whole, the sponsor's SponsorRegistry balance (lockedBalanceOf) read 409_994_484_990_000_000_000 wei at block 34483708 and 409_994_484_990_000_000_000 wei at block 34483709, so the block charged 0 wei against 0 wei owed by its sponsored txs: block verdict MATCHED (the vault paid exactly what the receipts say it owed, no registry write seen in the block).

### T2 DECLINED_SENDER_PAID

Tx 0xfbb7e9aa is a type 0x53 transaction from 0xcde6...5e57, included in block 34483714 at index 0 with receipt status 0 (reverted).

Who paid: the sender 0xcde6...5e57. The tx names the sponsor 0xfa21...431b as payer but no QuotaReserved log from the sponsor exists for it, so no sponsor approval is observed (the node's reason for the failure is not exposed). The tx was included with status 0 and used the sender's nonce. The sender's balance moved -27_399_000_000_000 wei across the block, which the balance equation attributes as 27_399_000_000_000 wei of fee (gasUsed x 1_000_000_000 wei).

Quota debited: none, so the sender's budget at the sponsor is unchanged by this tx. The sender's remaining budget at the sponsor read 19_903_614_000_000_000 wei at block 34483713 and 19_903_614_000_000_000 wei at block 34483714, a drop of 0 wei, equal to everything this sender reserved in the block.

Vault: this tx does not touch it and the vault book excludes it. For the block as a whole, the sponsor's SponsorRegistry balance (lockedBalanceOf) read 409_994_484_990_000_000_000 wei at block 34483713 and 409_994_484_990_000_000_000 wei at block 34483714, so the block charged 0 wei against 0 wei owed by its sponsored txs: block verdict MATCHED (the vault paid exactly what the receipts say it owed, no registry write seen in the block).

### T5 DECLINED_SENDER_PAID

Tx 0x19c0abc7 is a type 0x53 transaction from 0xcde6...5e57, included in block 34483719 at index 0 with receipt status 0 (reverted).

Who paid: the sender 0xcde6...5e57. The tx names the sponsor 0xfa21...431b as payer but no QuotaReserved log from the sponsor exists for it, so no sponsor approval is observed (the node's reason for the failure is not exposed). The tx was included with status 0 and used the sender's nonce. The sender's balance moved -27_983_000_000_000 wei across the block, which the balance equation attributes as 27_983_000_000_000 wei of fee (gasUsed x 1_000_000_000 wei).

Quota debited: none, so the sender's budget at the sponsor is unchanged by this tx. The sender's remaining budget at the sponsor read 19_903_614_000_000_000 wei at block 34483718 and 19_903_614_000_000_000 wei at block 34483719, a drop of 0 wei, equal to everything this sender reserved in the block.

Vault: this tx does not touch it and the vault book excludes it. For the block as a whole, the sponsor's SponsorRegistry balance (lockedBalanceOf) read 409_994_484_990_000_000_000 wei at block 34483718 and 409_994_484_990_000_000_000 wei at block 34483719, so the block charged 0 wei against 0 wei owed by its sponsored txs: block verdict MATCHED (the vault paid exactly what the receipts say it owed, no registry write seen in the block).

### T3 SPONSORED_OK

Tx 0x1dd67d81 is a type 0x53 transaction from 0xcde6...5e57, included in block 34483724 at index 0 with receipt status 1 (success).

Who paid: the sponsor 0xfa21...431b is the fee payer (the tx's payer field names it and a QuotaReserved log from it carries this sender and nonce). The sender 0xcde6...5e57 paid no fee: its native balance moved 0 wei across the block.

Quota debited: 534_770_000_000_000 wei, the reservation (QuotaReserved.reservedWei); gasLimit 53477 x maxFeePerGas 10_000_000_000 wei = 534_770_000_000_000 wei, which equals the reservation. The sender's remaining budget at the sponsor read 19_903_614_000_000_000 wei at block 34483723 and 19_368_844_000_000_000 wei at block 34483724, a drop of 534_770_000_000_000 wei, equal to everything this sender reserved in the block.

Fee obligation: gasUsed 34266 x effectiveGasPrice 1_000_000_000 wei (receipt) = 34_266_000_000_000 wei, so 15.6x as much quota was debited as the vault was charged. Only the obligation leaves the vault; the quota is debited the reservation (the 500_504_000_000_000 wei difference is not credited back by block 34483724).

Vault: the sponsor's SponsorRegistry balance (lockedBalanceOf) read 409_994_484_990_000_000_000 wei at block 34483723 and 409_994_450_724_000_000_000 wei at block 34483724, so the block charged 34_266_000_000_000 wei against 34_266_000_000_000 wei owed by its sponsored txs: block verdict MATCHED (the vault paid exactly what the receipts say it owed, no registry write seen in the block).

### T4 SPONSORED_OK

Tx 0xcb7d98f3 is a type 0x53 transaction from 0xcde6...5e57, included in block 34483730 at index 0 with receipt status 1 (success).

Who paid: the sponsor 0xfa21...431b is the fee payer (the tx's payer field names it and a QuotaReserved log from it carries this sender and nonce). The sender 0xcde6...5e57 paid no fee: its native balance moved 0 wei across the block.

Quota debited: 75_386_000_000_000 wei, the reservation (QuotaReserved.reservedWei); gasLimit 37693 x maxFeePerGas 2_000_000_000 wei = 75_386_000_000_000 wei, which equals the reservation. The sender's remaining budget at the sponsor read 19_368_844_000_000_000 wei at block 34483729 and 19_293_458_000_000_000 wei at block 34483730, a drop of 75_386_000_000_000 wei, equal to everything this sender reserved in the block.

Fee obligation: gasUsed 34266 x effectiveGasPrice 1_000_000_000 wei (receipt) = 34_266_000_000_000 wei, so 2.2x as much quota was debited as the vault was charged. Only the obligation leaves the vault; the quota is debited the reservation (the 41_120_000_000_000 wei difference is not credited back by block 34483730).

Vault: the sponsor's SponsorRegistry balance (lockedBalanceOf) read 409_994_450_724_000_000_000 wei at block 34483729 and 409_994_416_458_000_000_000 wei at block 34483730, so the block charged 34_266_000_000_000 wei against 34_266_000_000_000 wei owed by its sponsored txs: block verdict MATCHED (the vault paid exactly what the receipts say it owed, no registry write seen in the block).

## Account snapshots

Taken by `prove --broadcast` before the first send (block 34483686) and after the last (block 34483732).

| acct | granted | budget before (wei) | budget after (wei) | native balance before (wei) | native balance after (wei) | nonce |
|---|---|---|---|---|---|---|
| A | true | 20_000_000_000_000_000 | 19_293_458_000_000_000 | 19_979_000_000_000_000 | 19_886_765_000_000_000 | 1 -> 7 |
| B | true | 10_000_000_000_000_000 | 9_924_614_000_000_000 | 19_979_000_000_000_000 | 19_979_000_000_000_000 | 1 -> 2 |
| C | false | 0 | 0 | 19_979_000_000_000_000 | 19_979_000_000_000_000 | 1 -> 1 |

## Self-audit

- Account A: budget fell 706_542_000_000_000 wei; the reservations of its 4 reserving tx(s) sum to 706_542_000_000_000 wei: equal.
- Account A: native balance fell 92_235_000_000_000 wei; its measured sender-paid charges sum to 92_235_000_000_000 wei: equal.
- Account B: budget fell 75_386_000_000_000 wei; the reservations of its 1 reserving tx(s) sum to 75_386_000_000_000 wei: equal.
- Account B: native balance fell 0 wei; its measured sender-paid charges sum to 0 wei: equal.
- Every own block reconciled: 34483699 MATCHED, 34483704 MATCHED, 34483709 MATCHED, 34483714 MATCHED, 34483719 MATCHED, 34483724 MATCHED, 34483730 MATCHED.
- Quota: 7 included txs, 0 not included; account C untouched (nonce, balance and budget identical before and after).

### What this file does not claim

- It does not claim mainnet behaviour, or anything about transactions that are not listed here.
- "Vault charged = owed" is observed from `lockedBalanceOf` at N-1 and N plus the absence of any registry write among the block's transactions and logs; `debug_trace*` is disabled on the public RPC, so a hidden write cannot be excluded by trace.
- The decline rows (T2/T5) show what the endpoint's node did when they were included. The sponsored-transaction proposal (https://github.com/PharosNetwork/pharos-proposal/blob/main/proposals/sponsored_transaction.md) says: "A transaction that fails a funding check or payer authorization is invalid and MUST NOT be included in a valid block." We read a sponsor decline as a payer-authorization failure: the proposal defines contract payer authorization as a `willPay` call that succeeds and returns `true`, and says a failed authorization produces no receipt, fee charge or nonce increment. The node instead included T2/T5 with status 0 and charged the sender, so these two rows are a documentation-versus-chain observation on one client version, not a defect claim.
- Tier VERIFIED on a decline says who paid (the sender's balance equation closed), not why the sponsor did not approve it; the node does not expose the reason.
- The sponsor and registry function names (willPay, checkPayment, lockedBalanceOf, remainingBudgetWei, granted) are those of the starter kit's published ABI (abi/contracts.json); this repo re-derives each selector from its signature and confirms it against live results. The registry getter maxGasPriceOf is not in that file.

## Reproduce

```
npm ci && npm run build
npm run verify-boundaries                                  # LIVE: re-reads these hashes from the chain
node dist/cli.js prove --verify evidence --replay evidence/rpc-cache   # OFFLINE, same verdicts
node dist/cli.js audit --tx <hash> --replay evidence/rpc-cache         # who paid / quota / why, one hash
```

