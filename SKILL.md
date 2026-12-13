---
name: settleprove
description: Read-only fee-attribution reconciler for Pharos type-0x53 sponsored transactions. Use it to find out who paid for a sponsored tx and how much quota it debited (audit --tx), to audit a sponsor's vault against receipts over a block range (audit), to shrink a call's reservation (size), and to re-verify a boundary run offline (prove --verify). Atlantic Testnet, no keys needed for any read command.
---

# settleprove

Reconciles three books for a Pharos sponsor (the SponsorRegistry vault, each sender's quota budget, each sender's own balance) against the receipts of the type-0x53 transactions it sponsored. Output is enum verdicts and evidence tiers, never a probability.

## Setup (once)

```
npm ci && npm run build        # Node 22.12+ (vitest 5 needs it; `.nvmrc`); no global install, no npx package
```

Environment (names only; the CLI reads the process environment, never a `.env` file):
`PHAROS_RPC_URL` (default: the public Atlantic endpoint, 500 requests per 5 minutes), `PHAROS_SPONSOR` (default: ChallengeSponsor `0xfa219F1493D5ee63cEbC266327E40F0A299D431B`), `PHAROS_ADDR_A`, `PHAROS_ADDR_B` (public addresses, `prove` only), `PHAROS_ADDR_C` and `PHAROS_REFERENCE_APP` (optional, `prove`). Private keys (`PHAROS_KEY_A`, `PHAROS_KEY_B`) are read only by `prove --broadcast` and `prove --no-send`; no other command touches them.

## Which command answers which question

| question | command |
|---|---|
| Who paid for this tx, how much quota did it debit, and why? | `node dist/cli.js audit --tx 0xHASH [0xHASH ...]` |
| Does the sponsor's vault match its receipts over a range? | `node dist/cli.js audit --from-block N --to-block M` |
| What is declined or reserved-without-settlement in these specific blocks? | `node dist/cli.js audit --blocks N,M` |
| How much quota will my call reserve, and what is the smallest safe sizing? | `node dist/cli.js size --sender 0x.. --target 0x.. --data 0x..` |
| Preflight (grants, budgets, balances) and the dry-run boundary plan for my two accounts, nothing sent | `node dist/cli.js prove` (needs `PHAROS_ADDR_A`, `PHAROS_ADDR_B`) |
| Do the committed boundary hashes still verify? | `npm run verify-boundaries` (live), or `node dist/cli.js prove --verify evidence --replay evidence/rpc-cache` (offline) |
| Render the proof file | `node dist/cli.js prove --proof evidence --out SUBMISSION_PROOF.md` |
| Would the sponsor accept a C-spoof (`payerData` naming A) or a gas limit over the cap? (read-only previews, no send) | `node scripts/probe-isolation.mjs` (after `npm run build`; `PHAROS_ADDR_A/B/C`); coverage table: `docs/BOUNDARY-COVERAGE.md` |

`--ci` prints JSONL (one record per tx or block, the summary last, wei as decimal strings). `--cache-dir D` records every block-pinned request; `--replay D` answers only from that cache and exits 2 with the missing items on any miss (it never goes live). `--rpc URL` overrides `PHAROS_RPC_URL` (not with `--replay`); `--registry`, `--concurrency` and `--jsonl FILE` are on `audit`.

`audit --tx` picks the sponsor per hash: `--sponsor` or `PHAROS_SPONSOR` if set, otherwise the sponsor named in a type-0x53 tx's own `payer` field, otherwise ChallengeSponsor (a plain type-0x2 call to a sponsor other than ChallengeSponsor needs `--sponsor`). Hashes may be given as separate arguments, comma- or space-separated. With two hashes of the same call it also prints the reservation-vs-settlement pair.

Cost: a live range audit makes about 8 requests per activity block and the public endpoint allows about 500 requests per 5 minutes (this client throttles to 450), so the 104,000-block pinned window takes at least about 10 minutes live. For anything in `evidence/`, use `--replay evidence/rpc-cache` (no network, byte-identical output); for a few known blocks use `--blocks` or `--tx`. `prove --proof` without `--replay` is LIVE (it reads the stamp); with `--replay` the two stamp rows read `UNOBSERVABLE` and everything below them is byte-identical.

## Reading a result

- Per-tx verdicts: `SPONSORED_OK`, `APPROVED_TARGET_REVERTED`, `DECLINED_SENDER_PAID`, `RESERVED_WITHOUT_SPONSORED_TX`, `UNRESOLVED`.
- Per-block verdicts: `MATCHED`, `PARTIAL_DEBIT`, `NOT_RECONCILABLE`, `UNEXPLAINED`. Only `UNEXPLAINED` is a finding, and it is headlined only after `node scripts/recompute-block.mjs --blocks N` (independent raw-RPC recomputation) agrees.
- Evidence tiers: `VERIFIED` (observed directly), `INFERRED` (concluded from an absence or a computed price), `UNOBSERVABLE` (the node did not return what the claim needs). Quote the tier with the verdict. On a decline, `VERIFIED` says who paid, not why the sponsor did not approve it.
- Identity: `audit --tx` re-derives the hash and sender from the RPC's own fields; `VERIFIED` means exactly that, and an `UNOBSERVABLE` identity is reported as a finding.
- The vault claim is premise-qualified: no registry write seen in the block's txs or logs, traces are off. Function names (`willPay`, `checkPayment`, ...) follow the starter kit's published ABI (`abi/contracts.json`).

Exit codes. `0` clean (an `audit` range with no sponsor activity exits 0 with basis `NO_ACTIVITY` and claims nothing). `1` a finding: `audit`, anything that refuses the clean "0 wei unexplained" statement (an `UNEXPLAINED` or `NOT_RECONCILABLE` block, a budget-book mismatch, also one next to a same-block sponsor admin call, an unreadable vault or budget, an `UNRESOLVED` row) (`--strict` also: a doc-vs-chain row); `audit --tx`, a hash not cleanly attributed (outside the sponsor's books, `UNRESOLVED`, a decline whose sender payment is not established, an `UNEXPLAINED` or `NOT_RECONCILABLE` block or an unreconciled vault basis for a sponsored tx, budget mismatch, identity not `VERIFIED`, a violated EIP field constraint); `prove --verify` / `--proof`, a failed gate; `prove` dry run, a predictor mismatch, a cap breach or a preflight problem; `size`, no sizing exists (the call fails with `payer` even at the sponsor's gas cap) or the base fee exceeds the fee cap clamped to `maxGasPriceOf` (a `REFUSED:` line); `prove --broadcast` / `--no-send`, a refused send or a blocked ledger. `2` usage error (including a missing or mismatched signing key), RPC error, replay-cache miss, or a `--tx` hash the node does not have, has not included yet, or could not be read.

## Safety rules for an agent

- Every command above is read-only. The only command that spends testnet quota is `prove --broadcast`: never run it unless the human asked for it, never from an unattended job, and read its dry-run table first (`prove` without flags). `--no-send` signs but sends nothing.
- Never print, log or commit a private key. Never create extra wallets for it: `prove --broadcast` and `--no-send` refuse to sign with any key that does not control the `PHAROS_ADDR_A` / `PHAROS_ADDR_B` you gave, and the bounty is scored on the assigned accounts.
- Sizing advice from `size` is a measured reservation for one call at one block; quote its output, do not extrapolate to other calls.
- Atlantic Testnet only; state the `web3_clientVersion` (printed by `prove --proof`) when reporting a finding.

## Where the evidence lives

`SUBMISSION_PROOF.md` (boundary run, one row per tx), `evidence/` (request cache, audit outputs, run records), `docs/FINDINGS.md` (aggregates over two real ranges), `docs/FEE-ATTRIBUTION.md` (the model), `docs/DX-NOTES.md` (friction log).
