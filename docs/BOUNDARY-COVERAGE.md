# Boundary coverage: what the brief asks, what this repo shows, and how it was observed

The brief's section 5 lists the cases below (a row marked preview-only or not attempted says so). This table says, for each, whether there is a confirmed receipt, a read-only preview, or nothing, so a reviewer does not have to infer it. A **receipt** is a transaction included on Atlantic (permalinks and full hashes in `SUBMISSION_PROOF.md`). A **preview** is a `checkPayment` `eth_call` against the sponsor at a pinned block: it shows the decision the sponsor would take, it is not a receipt, and no transaction is signed or sent to produce it.

| brief case | observed how | result | where |
|---|---|---|---|
| Account B control: a clean sponsored tx that keeps B's quota usable | receipt T0 (block 34,483,699, status 1) | `SPONSORED_OK`; B's budget fell by exactly its own reservation of 75,386,000,000,000 wei | `SUBMISSION_PROOF.md` T0 |
| A. nonzero value | receipt T2 (block 34,483,714) and preview P4 | included, status 0, sender-paid, no `QuotaReserved`; A's budget read 19,903,614,000,000,000 wei before and after; the preview says `NonZeroValue` | `SUBMISSION_PROOF.md` T2, `evidence/isolation-probes.json` |
| A. changed function selector | receipt T5 (block 34,483,719) and preview P5 | the same, budget unchanged; the preview says `WrongSelector` | `SUBMISSION_PROOF.md` T5 |
| A. changed target contract | **preview only** (P6), no receipt | `run(1)` aimed at another contract (the sponsor's own address) gets `WrongTarget` | `evidence/isolation-probes.json` |
| A. Account C claiming Account A's identity through `payerData` | **preview only** (P1, P3), no receipt | sender C with `payerData = abi.encode(address A)` gets `InsufficientBudget` with `availableWei` 0, the same answer as C with empty `payerData` (P2) and as C claiming B (P3). `availableWei` 0 equals C's own budget in `evidence/snapshots/pre.json`, while A's and B's are nonzero, so no row used their budgets. That the sponsor ignores `payerData` here is inferred from the outputs of a read-only call (no trace is available); the kit's published `contracts/ChallengeSponsor.sol:138` (`remainingBudgetWei[ctx.sender]`) is consistent with it, and the deployed bytecode was not compared. A view `checkPayment` does not run `willPay`'s own sender check, so this is the sponsor's pre-flight decision, not the on-chain guard | `evidence/isolation-probes.json`, `scripts/probe-isolation.mjs` |
| A. gas limit outside the permitted cap | **preview only** (P7, P8), no receipt | `maxGasLimitPerTx()` reads 300,000; a bisection over `checkPayment` (fee cap 2 gwei) finds 300,000 `Approved` and 300,001 `GasLimitTooHigh` | `evidence/isolation-probes.json` |
| A. "invalid requests are blocked without consuming A's or B's quotas" | receipts T2 and T5 | on this endpoint (`web3_clientVersion` `portal/1.0.0` when `SUBMISSION_PROOF.md` was generated; the starter kit labels Atlantic v0.19.0, which this repo did not independently observe) the declines were **included**, failed and paid by the sender, not blocked before inclusion; the sponsor's quota was not debited (A's budget unchanged in both blocks). This repo reports it that way: FINDINGS row 1 | `SUBMISSION_PROOF.md` T2, T5 |
| B. an application revert still consumes quota and charges the payer | receipt T1 (block 34,483,704, status 0) | `APPROVED_TARGET_REVERTED`: `QuotaReserved` present, vault owes 34,233,000,000,000 wei | `SUBMISSION_PROOF.md` T1 |
| B. interleave sponsored calls, a self-paid direct `willPay`, and rejected requests | receipts T0, T1, T6, T2, T5, T3, T4 in that order, one per block | T6 (direct `willPay`) reserved 21,000,000,000,000 wei and the vault was charged 0; every one of the 7 own blocks reconciles `MATCHED` | `SUBMISSION_PROOF.md` Gates and Transactions |
| B. reconcile who paid each fee and show B's reserved quota stays intact | `prove --proof` self-audit (and per-hash `audit --tx`) | A's budget fall equals its 4 reservations (706,542,000,000,000 wei), B's fall equals its one reservation (75,386,000,000,000 wei), A's balance fall equals its sender-paid charges | `SUBMISSION_PROOF.md` self-audit |
| C. concurrent requests on the micro-pool (optional bonus) | not attempted | none | n/a |

## What this table does not claim

- The C-spoof and over-cap rows are previews of the sponsor's decision, observed once at block 34,486,488. A preview and a receipt can differ if the sponsor's policy changes between the read and a real send, or on a sponsor other than ChallengeSponsor. Sending those two would need a type-0x53 send beyond the 6 the plan allows (`src/prove/budget.ts` `CAPS`), so none were sent.
- B sent once (T0, the first send); B did not send after A's declines. "B's reserved quota stays intact" rests on B's budget at the sponsor being unchanged by everything A did (the before and after snapshots in `SUBMISSION_PROOF.md`), not on a second B transaction.
- Account C was not used to send anything; its nonce, native balance and budget are identical before and after (`SUBMISSION_PROOF.md`, Quota line).

## Reproduce the preview rows

Read-only, no keys. With the author's three public addresses (they are also in `evidence/snapshots/pre.json`) the replay is offline and byte-identical to `evidence/isolation-probes.json`:

```bash
npm ci && npm run build
PHAROS_ADDR_A=0xcdE6760ad0b4fF52Bcf626A35299C6808d935E57 \
PHAROS_ADDR_B=0x3C7f88Bd88b7b0e52AdcCa7AA15c62bBD23c9910 \
PHAROS_ADDR_C=0xEa4B2A720FF2DDD0D1de042C0f8BA9c353f49471 \
  node scripts/probe-isolation.mjs --replay evidence/rpc-cache-isolation --block 34486488 --out /tmp/iso.json
cmp /tmp/iso.json evidence/isolation-probes.json && echo IDENTICAL
```

With your own accounts, drop `--replay`/`--block` (add `--cache-dir` to keep your own cache): the script pins the block two behind the live head and asks the same questions of your three addresses. C should be an address with no budget on the sponsor.
