# Findings: what `audit` reads out of ChallengeSponsor's real traffic

Aggregates only. No cohort, account or person is named in this file; the per-tx rows (public chain addresses, as any explorer shows them) are in `evidence/audit-*.jsonl` because offline replay needs them.

All numbers below are printed by `node dist/cli.js audit` over a pinned block range against the ChallengeSponsor `0xfa219F1493D5ee63cEbC266327E40F0A299D431B` on Pharos Atlantic Testnet (chain 688689), recorded once from the public RPC into `evidence/rpc-cache/` and re-rendered offline with the network blocked. Source of every figure: `evidence/audit-pinned-window.txt`, `evidence/audit-later-range.txt` (human output), the `.jsonl` next to them (machine output), `evidence/audit-runs.md` (how they were produced).

## Reproduce (no network, no keys)

```
npm ci && npm run build
node dist/cli.js audit --from-block 34256218 --to-block 34360217 --replay evidence/rpc-cache   # pinned window
node dist/cli.js audit --from-block 34360218 --to-block 34482000 --replay evidence/rpc-cache   # later range
```

The stdout of each (with `NO_COLOR=1`) is byte-identical to `evidence/audit-pinned-window.txt` and `evidence/audit-later-range.txt` (`evidence/replay-cmp.txt` records the `cmp`). Drop `--replay evidence/rpc-cache` to re-read the same blocks live from the public endpoint (at least about 10 minutes for the pinned window (906 requests were recorded; no wall-clock time was kept): this client throttles itself to 450 requests per 5 minutes, under the 500 the starter kit's `config.atlantic.json` lists as the public limit; https://github.com/code-tsao/pharos-sponsored-tx-challenge-starter-kit).

## Result 1: the vault paid what the receipts say it owed, to the wei (vault book; no registry write seen)

| | pinned window 34,256,218 to 34,360,217 | later range 34,360,218 to 34,482,000 |
|---|---|---|
| blocks scanned / with a `QuotaReserved` from the sponsor | 104,000 / 85 | 121,783 / 75 |
| blocks with sponsored fees `MATCHED` | 82 of 82 (plus 3 blocks whose only activity is a direct `willPay`: owed 0, vault delta 0) | 75 of 75 |
| vault charged vs fee obligations (wei) | 2,842,955,000,000,000 = 2,842,955,000,000,000 | 2,603,556,000,000,000 = 2,603,556,000,000,000 |
| `UNEXPLAINED` / `NOT_RECONCILABLE` / `PARTIAL_DEBIT` blocks | 0 / 0 / 0 | 0 / 0 / 0 |
| tx rows by tier | 86 `VERIFIED` | 76 `VERIFIED` |

"Charged" is `lockedBalanceOf(sponsor)` read from SponsorRegistry at block N-1 minus the same read at N; "owed" is the sum of `gasUsed x effectiveGasPrice` from the receipts of the approved sponsored txs in N. They agree to the wei in every block with a sponsored fee. This is a premise-qualified statement: no registry write was seen among the block's txs or logs, and `debug_trace*` is disabled on the public RPC, so a hidden write cannot be excluded by trace. An independent recomputation (`scripts/recompute-block.mjs`: raw JSON-RPC and bigint arithmetic, importing nothing from `src/`) agreed with the engine on 10 sampled blocks; that is a sample, not the whole range (`evidence/recompute-check-*.txt`).

## Result 2: reservations are far larger than what settles (budget book)

| | pinned window | later range |
|---|---|---|
| reserved by sponsored txs (wei) | 58,176,152,000,000,000 | 36,527,241,800,000,000 |
| their fee obligations (wei) | 2,842,955,000,000,000 | 2,603,556,000,000,000 |
| ratio reserved / obligation (sponsored txs only) | 20.5x | 14.0x |
| direct `willPay` reservations (settle nothing) | 3, 994,770,000,000,000 wei | 0 |

A reservation is `gasLimit x maxFeePerGas`; the vault is charged `gasUsed x effectiveGasPrice`. The ratio is a property of the traffic these two ranges contain, not of the sponsor and not of "builders": individual txs run from 1.2x (16 txs in the later range already carry a tight gas limit and a 1 gwei fee cap) to 43.8x. It says nothing about traffic outside these ranges. `docs/FEE-ATTRIBUTION.md` explains the mechanism; `settleprove size` is the tool that shrinks the reservation for a given call, and `SUBMISSION_PROOF.md` shows one call reserved twice on chain (kit-default sizing 534,770,000,000,000 wei vs `size` output 75,386,000,000,000 wei) with the same 34,266,000,000,000 wei settled.

## Result 3: documentation versus chain rows

Each row is labelled `expected` (the node does what the documentation says), `discrepancy` (the documentation says one thing and the node did another) or `unstated` (the documentation does not settle the question; the measurement does). A discrepancy is a measurement on one RPC endpoint, never a defect claim.

| # | statement in the documentation | what the chain did | label |
|---|---|---|---|
| 1 | The sponsored-transaction proposal (https://github.com/PharosNetwork/pharos-proposal/blob/main/proposals/sponsored_transaction.md): "A transaction that fails a funding check or payer authorization is invalid and MUST NOT be included in a valid block." | A sponsor decline (`value = 1` and a non-allowed selector, both sent from the assigned accounts) was INCLUDED in a block with receipt status 0, used the sender's nonce, emitted no `QuotaReserved`, and the sender paid `gasUsed x 1 gwei` (27,399 and 27,983 gas). A pre-existing population decline shows the same shape (`evidence/audit-decline-34449210.txt`). | discrepancy |
| 2 | The starter kit README (https://github.com/code-tsao/pharos-sponsored-tx-challenge-starter-kit): "A sponsor decline normally appears as an included, failed receipt." | Same observation as row 1. | expected |
| 3 | Gas-model page (https://docs.pharos.xyz/getting-started/gas-model.md): "Transaction fee model: Charged by gas_limit at inclusion time" and "Refund logic: Full EVM-style refund tracking supported, but refund does not affect charge". | On the three sender-paid txs (two declines and a direct call to the sponsor) the sender's balance fell by `gasUsed x effectiveGasPrice`, not `gasLimit x price` (T2: gas limit 37,693, gas used 27,399, balance fell 27,399 gwei; over the three txs A's balance fell by exactly the sum of their `gasUsed x 1 gwei`). The page reads as a charge by gas limit that a refund does not change; whether unused gas is returned at inclusion is not stated. | unstated (the page does not say whether unused gas is charged; measured: it is not) |
| 4 | EIP: the payer's obligation is settled from the sponsor's vault. | `lockedBalanceOf` moves by exactly `gasUsed x effectiveGasPrice` per block, including when the target call reverts (`APPROVED_TARGET_REVERTED`). | expected |
| 5 | The organizers' quota announcement for the assigned accounts (A 0.02 PROS, B 0.01 PROS, C 0), which `evidence/snapshots/pre.json` matches (A 20,000,000,000,000,000 wei, B 10,000,000,000,000,000, C 0). | Quota debited is the reservation (`gasLimit x maxFeePerGas`), read from `remainingBudgetWei` at N-1 and N, not the fee actually settled. A reverted target call still debits it. Observed: the difference was still debited at block N, in the post-run snapshot (block 34,483,732) and at block 34,546,374, about 62,600 blocks later (`evidence/refund-check.txt`). | expected (the size of the gap is Result 2) |

Row 1's count in the footer (`doc-vs-chain rows`) is 1 whenever at least one decline is in the audited blocks, however many declines carry it: it counts the observation, not the transactions.

## Limits

- Declines emit no log, so `audit` over a range sees them only inside blocks that also hold a `QuotaReserved` (the "0" declines in the two ranges above is a count inside those blocks). `audit --tx <hash>` and `audit --blocks N,M` read any block you name.
- Tier `VERIFIED` on a decline says who paid (the sender's balance equation closed), not why the sponsor did not approve it: the node does not expose the reason.
- Function names of the sponsor and registry (`willPay`, `checkPayment`, `lockedBalanceOf`, `remainingBudgetWei`, `granted`) follow the human-readable ABIs the starter kit publishes (`abi/contracts.json`, `contracts/ChallengeSponsor.sol` at commit 9e5d8d65); this repo re-derives each selector from its signature and checks it against live call results. The registry getter `maxGasPriceOf` is not in the kit's ABI file.
- Atlantic Testnet only, one RPC endpoint (its `web3_clientVersion`, stamped in `SUBMISSION_PROOF.md`, reads `portal/1.0.0`, which may be a gateway in front of the node, so the node version is not known), one sponsor.
