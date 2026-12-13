<div align="center">
  <h1>SettleProve ⚖️</h1>
  <p><em>Who paid for this sponsored transaction, how much quota did it debit, and does the sponsor's vault agree with the receipts, to the wei?</em></p>

  <p>A read-only CLI for Pharos type-0x53 sponsored transactions. The vault balance alone is "not sufficient attribution evidence", so SettleProve reconciles three books per block against receipts and prints enum verdicts with evidence tiers, never a probability. On the sponsor's real Atlantic traffic (82 sponsored blocks in the pinned window) the vault matched the receipts to the wei, and the quota debited was <strong>20.5x</strong> what settled.</p>

  <br/>

  [![Repo](https://img.shields.io/badge/💻_Source-GitHub-181717?style=for-the-badge)](https://github.com/edycutjong/settleprove)
  [![Built for Pharos](https://img.shields.io/badge/Pharos-Build_Gasless_·_Track_2-8b5cf6?style=for-the-badge)](https://atlantic.pharosscan.xyz)

  <br/>

  [![CI](https://github.com/edycutjong/settleprove/actions/workflows/ci.yml/badge.svg)](https://github.com/edycutjong/settleprove/actions/workflows/ci.yml)
  ![Node](https://img.shields.io/badge/Node_22.12+-339933?style=flat&logo=node.js&logoColor=white)
  ![TypeScript](https://img.shields.io/badge/TypeScript-3178C6?style=flat&logo=typescript&logoColor=white)
  ![viem](https://img.shields.io/badge/viem_2.x-1E1E1E?style=flat)
  ![Vitest](https://img.shields.io/badge/Vitest-6E9F18?style=flat&logo=vitest&logoColor=white)
  [![License](https://img.shields.io/badge/License-Apache_2.0-yellow)](LICENSE)

</div>

---

## 📸 See it in Action

Real output, nothing edited. Every number below is in `evidence/` and re-renders byte for byte offline (see [Getting Started](#-getting-started)), except the no-refund read at block 34,546,374, a live keyless read recorded in `evidence/refund-check.txt`.

**The same call, sized two ways, offline** (`audit --tx` with the two hashes; the full per-tx paragraphs print above this, cut here):

```text
$ node dist/cli.js audit --tx 0x1dd67d816308961aca3fdcdf2b371b6a2c86f2d081bbb5c5013aad1751a5c417 0xcb7d98f3657dac3b35e24c697c41bd42bdde3043b9e89fcee62fcab346012f65 --replay evidence/rpc-cache
reservation vs settlement
  Same call, same 34_266_000_000_000 wei settled: 534_770_000_000_000 wei of quota debited (tx
  0x1dd67d81, gas limit 53477 x fee cap 10_000_000_000 wei) versus 75_386_000_000_000 wei (tx
  0xcb7d98f3, 37693 x 2_000_000_000 wei): 7.1x less quota for the same work.

audit --tx: 2 tx, 2 attributed with no findings, 0 with findings
```

**One transaction** (`audit --tx`, the reviewer mode; the Account B control tx, block 34,483,699, [explorer](https://atlantic.pharosscan.xyz/tx/0xa4075c6a1f2d0089d44d5c71cbe90d308795e9d721eab625da415cdb76341185)):

```text
verdict    SPONSORED_OK  tier VERIFIED  |  block 34483699: MATCHED
answer     paid by the sponsor 0xfa21...431b | quota debited 75_386_000_000_000 wei (2.2x the
           34_266_000_000_000 wei that settled) | approved, call succeeded
```

**A block range** (`audit --from-block 34256218 --to-block 34360217`, the footer):

```text
vault book    82/82 blocks with sponsored fees MATCHED  charged 2_842_955_000_000_000 vs owed 2_842_955_000_000_000 wei  0 wei unexplained (no registry write seen in block txs or logs; traces are off)
budget book   reserved by sponsored txs 58_176_152_000_000_000  vs  their fee obligations 2_842_955_000_000_000 wei  ->  20.5x  |  direct willPay reservations 3 (994_770_000_000_000 wei, settle nothing)
```

**The same call, sized two ways** (`size`, and both transactions are on chain: [`0x1dd67d81…`](https://atlantic.pharosscan.xyz/tx/0x1dd67d816308961aca3fdcdf2b371b6a2c86f2d081bbb5c5013aad1751a5c417) vs [`0xcb7d98f3…`](https://atlantic.pharosscan.xyz/tx/0xcb7d98f3657dac3b35e24c697c41bd42bdde3043b9e89fcee62fcab346012f65)):

| `run(1)` | gas limit x fee cap | quota debited | settled from the vault | reserved / settled |
|---|---|---|---|---|
| starter-kit default sizing | 53,477 x 10 gwei | 534,770,000,000,000 wei | 34,266,000,000,000 wei | 15.6x |
| `settleprove size` output | 37,693 x 2 gwei | 75,386,000,000,000 wei | 34,266,000,000,000 wei | 2.2x |

Same call, same gas settled, 7.1x less quota debited. The sponsor's own `checkPayment` approves both sizings. The 7.1x is two levers multiplied: gas limit 53,477 to 37,693 (1.42x; `size` bisects the smallest gas limit at which the call succeeds with `payer` set, plus a 10% margin) and fee cap 10 to 2 gwei (5x; `size` uses 2x the base fee, clamped to the registry's `maxGasPriceOf`, 20 gwei here). The unused reservation is not credited back: A's remaining budget still read 19_293_458_000_000_000 wei at block 34,546,374, about 62,600 blocks after A's last send, the same as right after the run ([`evidence/refund-check.txt`](evidence/refund-check.txt)).

**Expected versus discrepancy.** Approved txs, the vault charge and the reservation rule all behave as documented (`expected`). One row does not: a sponsor decline (T2, T5) was **included** with status 0 and paid by the sender, which the sponsored-transaction proposal says "MUST NOT be included in a valid block" (a `discrepancy` against the proposal) and the starter kit README describes as normal (`expected` against the kit). Each row and its source: [`docs/FINDINGS.md`](docs/FINDINGS.md).

## 💡 The Problem & Solution

### The Problem

The Pharos brief says it directly: "Changes in the shared vault balance alone are not sufficient attribution evidence." A sponsored transaction (type `0x53`) moves its fee to a sponsor's vault in SponsorRegistry, but that vault is shared by every sender, so its delta mixes everyone's transactions. Reviewers who want to know which account paid a fee, or whether a "declined" transaction cost the sponsor anything, must join receipts, balances and settlement state by hand, block by block.

### The Solution

`settleprove audit` does that join for a transaction, a list of blocks, or a range, from chain data alone, with no keys and no spend:

- **Per block, per payer:** the sum of `gasUsed x effectiveGasPrice` of the sponsor's approved transactions (what the vault *owes*), against `lockedBalanceOf(sponsor)` at N-1 and N (what it *charged*).
- **Three books:** the vault (above), each sender's quota budget (`remainingBudgetWei` vs the `reservedWei` in its `QuotaReserved` logs), and each sender's own native balance.
- **Four block verdicts:** `MATCHED` (the vault charge equals what the receipts owe), `PARTIAL_DEBIT` (the vault was drained, so it charged less than owed, which is the EIP's short-vault rule), `NOT_RECONCILABLE` (another transaction in the block may write the vault, so no claim is made), `UNEXPLAINED` (none of those; printed at once and headlined only after an independent recompute agrees). A block the node no longer serves state for says so instead of guessing.
- **Five per-transaction verdicts:** `SPONSORED_OK`, `APPROVED_TARGET_REVERTED`, `DECLINED_SENDER_PAID`, `RESERVED_WITHOUT_SPONSORED_TX`, `UNRESOLVED`.
- **Three evidence tiers per row:** `VERIFIED` (observed directly: the receipt's fee price, a balance equation that closes, the transaction hash and sender re-derived from the RPC's own fields), `INFERRED` (concluded from the absence of a log or from a computed price), `UNOBSERVABLE` (the node did not return what the claim needs). A tier says how a fact was observed. It is never a probability.
- **A block basis** for the whole verdict: `SETTLEMENT_RECONCILED`, `RECEIPT_ONLY` or `UNOBSERVABLE`, depending on what the node returned for that block.

The write-up of what the numbers mean is in [`docs/FEE-ATTRIBUTION.md`](docs/FEE-ATTRIBUTION.md).

## 🏗️ Architecture & Tech Stack

```mermaid
flowchart LR
  RPC[(Atlantic JSON-RPC)] --> C[rpc.ts + chain.ts<br/>block-pinned reads, cache / replay]
  C --> E[engine.ts<br/>activity blocks from QuotaReserved logs]
  C --> T[txmode.ts<br/>audit --tx: re-derive hash and sender]
  T --> K[codec53.ts<br/>type 0x53 encode / decode]
  T --> E
  E --> X[classify.ts<br/>one tx + receipt -> row]
  X --> R[reconcile.ts<br/>vault, budget, sender books]
  R --> P[report.ts<br/>ledger, footer, JSONL]
```

Arrows show data flow, not imports: `engine.ts` calls `classify.ts` and `reconcile.ts`, and `cli.ts` calls `report.ts`. `txmode.ts` also uses `prove/verify.ts` (`identity1559`). `txmode.ts` calls `engine.runAudit` for the block join. `sizer.ts` (`size`) and `src/prove/` (`prove`) read through the same `rpc.ts` layer. Modules are the files in `src/`; this diagram lists the audit path only.

| layer | choice |
|---|---|
| Runtime | Node 22.12+ (the vitest 5 floor; `.nvmrc` pins 22), TypeScript, plain CLI (`settleprove audit | size | prove`), no frontend |
| Chain access | [viem](https://viem.sh) 2.x for RLP, keccak256 and secp256k1 recover; raw `eth_sendRawTransaction` for type `0x53` (viem has no native `0x53`) |
| Event topics and selectors | derived from signatures at load time (`src/abi.ts`), never pasted constants |
| Tx codec | an independent type-`0x53` codec (`src/codec53.ts`), anchored to the EIP test vector and to seven real Atlantic hashes cross-checked with `cast to-rlp` and `cast keccak` (`evidence/cast-crosscheck.json`) |
| Offline replay | `--cache-dir D` records every block-pinned request; `--replay D` answers only from that cache and exits 2 on any miss |
| Output | human ledger and footer, or `--ci` JSONL (wei as decimal strings) |

## 🏆 Pharos Integration

Track 2, Preflight Guard, Diagnostics, or Pool Monitor (SDK / CLI). The contract surface it reads on Atlantic Testnet (chain id 688689):

| what | address / value |
|---|---|
| Sponsor under test (ChallengeSponsor) | `0xfa219F1493D5ee63cEbC266327E40F0A299D431B` |
| SponsorRegistry | `0x6971878d08a820dcd2ac83a879752788ade4f6c5` |
| Transaction type | `0x53`, 8-field `PaymentContext`, `willPay` selector `0x1e0cf379` |

Calls used include: `lockedBalanceOf` (vault), `remainingBudgetWei` and `granted` (quota), `checkPayment` and `maxGasLimitPerTx` (the sponsor's own preview), the `QuotaReserved` event, plus `eth_getLogs`, `eth_getBlockByNumber`, `eth_getTransactionReceipt`, `eth_getBalance` and pinned `eth_call`. Function names follow the human-readable ABIs the starter kit publishes; this repo re-derives every selector from its signature and checks it against live call results (see limit 3 below).

Starter kit: [code-tsao/pharos-sponsored-tx-challenge-starter-kit](https://github.com/code-tsao/pharos-sponsored-tx-challenge-starter-kit), read at commit `9e5d8d65`. It is credited by link only. It ships no LICENSE file, so none of its code is copied or vendored here: the codec and the readers are reimplemented. What the kit already does and what this repo adds is a table in [`docs/VS-STARTER-KIT.md`](docs/VS-STARTER-KIT.md).

## ⛓️ Live Deployment

No wallet needed anywhere to audit: every `audit` and `prove --verify` read is a public call. Only the author's own boundary run spent testnet PROS, from the two assigned accounts, inside a quota cap fixed before the first send.

The boundary run (blocks 34,483,699 to 34,483,730, one transaction per block; the plan's recorded freeze time precedes the first send, a local-clock vs chain-clock consistency check, and its sha256 matches the send ledger). All seven blocks reconcile `MATCHED`, all rows `VERIFIED`. Full table with explorer links: [`SUBMISSION_PROOF.md`](SUBMISSION_PROOF.md).

| id | case | verdict | tx |
|---|---|---|---|
| T0 | Account B control: `run(1)` sized by `size` | `SPONSORED_OK` | [`0xa4075c6a1f`](https://atlantic.pharosscan.xyz/tx/0xa4075c6a1f2d0089d44d5c71cbe90d308795e9d721eab625da415cdb76341185) |
| T1 | A `run(0)`: approved, target reverts | `APPROVED_TARGET_REVERTED` | [`0x3e3c74016c`](https://atlantic.pharosscan.xyz/tx/0x3e3c74016c1b27f8f444fdf3b98b69f4ce605717f7c532dff300ae3a4d862a12) |
| T6 | A direct `willPay` call (self-paid, type `0x2`) | `RESERVED_WITHOUT_SPONSORED_TX` | [`0x24f7c818e9`](https://atlantic.pharosscan.xyz/tx/0x24f7c818e914c5fe8efd3e4c9725135249b97e6e09be322a88bbab81e6038833) |
| T2, T5 | A `run(1)` with value 1; A `ping()` (selector not allowed): declined, included, status 0 | `DECLINED_SENDER_PAID` | hashes in [`SUBMISSION_PROOF.md`](SUBMISSION_PROOF.md) |
| T3, T4 | the kit-default vs sized pair above | `SPONSORED_OK` | [`0x1dd67d81…`](https://atlantic.pharosscan.xyz/tx/0x1dd67d816308961aca3fdcdf2b371b6a2c86f2d081bbb5c5013aad1751a5c417), [`0xcb7d98f3…`](https://atlantic.pharosscan.xyz/tx/0xcb7d98f3657dac3b35e24c697c41bd42bdde3043b9e89fcee62fcab346012f65) |

Boundaries that are previews only, with no receipt (a spoof through `payerData`, a changed target, a gas limit over the cap), are labelled as previews in [`docs/BOUNDARY-COVERAGE.md`](docs/BOUNDARY-COVERAGE.md).

What the two real ranges say (`evidence/audit-pinned-window.txt`, `evidence/audit-later-range.txt`):

| range | blocks with sponsor activity | vault vs receipts | quota reserved / fees owed |
|---|---|---|---|
| 34,256,218 to 34,360,217 | 85 (82 with sponsored fees) | 82/82 `MATCHED`, 0 wei unexplained | 20.5x |
| 34,360,218 to 34,482,000 | 75 | 75/75 `MATCHED`, 0 wei unexplained | 14.0x |

## 📊 Engineering Rigor

| metric | value |
|---|---|
| Tests | 165 passing across 11 files (`npm test`; output in `evidence/test-run.txt`); CI runs them plus the offline reproduce on Node 22 and 24 |
| Offline reproduction | `scripts/reproduce.sh offline`: every committed output re-rendered from `evidence/rpc-cache` and compared byte for byte, 7 comparisons, all `IDENTICAL` (`evidence/reproduce-offline.txt`; an earlier network-blocked run is in `evidence/replay-cmp.txt`) |
| Independent recompute | `scripts/recompute-block.mjs` recomputes sampled blocks from raw RPC without the engine (`evidence/recompute-check-*.txt`) |
| Codec anchors | EIP test vector plus 7 real Atlantic hashes, `cast` agrees 7/7 |
| Quota spent by the author | within the caps in `src/prove/budget.ts`: 6 sponsored + 1 direct send, A reserved 706,542,000,000,000 wei and B 75,386,000,000,000 wei of quota; per-send rows in `evidence/send-ledger.json`, per-account budgets in `SUBMISSION_PROOF.md` |

### Fail-closed invariants (each has a test)

| control | why it matters | test |
|---|---|---|
| Replay fails closed | a missing cache entry must never fall through to a live read and silently change a number | `test/rpc.test.ts:38`, `test/engine.test.ts:87`, `test/cli.test.ts:41` |
| Moving block tags refused when caching | a "latest" read frozen into the cache would make a replay lie | `test/rpc.test.ts:51`, `test/rpc.test.ts:105` |
| Malformed `0x53` payloads rejected | 13 or 15 fields, a zero or short payer: no guessed decode | `test/codec53.test.ts:94`, `test/codec53.test.ts:106` |
| A key that does not control its address is refused, and is never echoed | the send path cannot be pointed at the wrong account | `test/send.test.ts:30` |
| Systemic sponsor errors are recognised and stop the run (`src/prove/send.ts` sets the ledger blocked) | a rejected plan is not retried into the quota | classifier `test/send.test.ts:55`, blocked ledger refuses resume `test/send.test.ts:108` |
| A plain tx that does not touch the sponsor is `OUT_OF_SCOPE` | no attribution is guessed | `test/txmode.test.ts:112` |
| The read-only commands never reference a private-key variable | `audit` and `size` cannot sign | `test/cli.test.ts:77` |

### Honest limits (6)

1. Atlantic Testnet only, one RPC endpoint (its `web3_clientVersion`, stamped in `SUBMISSION_PROOF.md`, reads `portal/1.0.0`, which may be a gateway in front of the node, so the node version is not known), one sponsor. Nothing here speaks for mainnet.
2. Declines emit no log, so a range `audit` sees them only inside blocks that also hold a `QuotaReserved`. Name other blocks with `audit --blocks N,M`; `audit --tx` reads any hash.
3. Function names of the sponsor and registry (`willPay`, `checkPayment`, `lockedBalanceOf`, `remainingBudgetWei`, `granted`) are INFERRED from the kit's published ABIs and confirmed by selector and live call results. They are not from a Pharos-published spec.
4. A `VERIFIED` decline says who paid (the sender's balance equation closed), not why the sponsor declined: the node does not expose the reason.
5. Refund of the unused quota: none seen. A's remaining budget read the same 19_293_458_000_000_000 wei in the post-run snapshot (block 34,483,732) and at block 34,546,374 ([`evidence/refund-check.txt`](evidence/refund-check.txt)); `audit` itself reports what was debited at block N and does not watch for a later credit.
6. Traces are off on the endpoint, so "no registry write seen" means none in the block's transactions or logs, not none at all. A block where another transaction might write the vault is reported `NOT_RECONCILABLE`, not matched.

The documentation-versus-chain rows and DX friction found while building are in [`docs/FINDINGS.md`](docs/FINDINGS.md) and [`docs/DX-NOTES.md`](docs/DX-NOTES.md).

## 🚀 Getting Started

### Prerequisites

Node 22.12+ (`nvm use` reads `.nvmrc`). No keys and no wallet for any read command. `PHAROS_RPC_URL` is optional (default: the public Atlantic endpoint, about 500 requests per 5 minutes, which this client throttles to 450).

### Installation

```bash
git clone https://github.com/edycutjong/settleprove && cd settleprove
npm ci && npm run build                                   # no global install, no npx package
scripts/reproduce.sh offline                              # no network, no keys: 7 byte-for-byte comparisons, exit 0 only if all are identical
node dist/cli.js audit --tx 0xa4075c6a1f2d0089d44d5c71cbe90d308795e9d721eab625da415cdb76341185 --replay evidence/rpc-cache   # who paid, offline
```

Live, against the chain:

```bash
node dist/cli.js audit --tx 0xHASH [0xHASH ...]                       # who paid, quota debited, why
node dist/cli.js audit --from-block N --to-block M                    # vault vs receipts over a range (roughly 8 to 9 requests per activity block)
node dist/cli.js audit --blocks N,M                                   # exactly these blocks (e.g. to see declines)
node dist/cli.js size --sender 0x.. --target 0x.. --data 0x..         # smallest succeeding gas + 10%, fee cap 2x base fee; checked with the sponsor's checkPayment (live only)
npm run verify-boundaries                                             # re-read and re-classify the committed boundary hashes
```

`--ci` prints JSONL. Exit codes: `0` clean, `1` a finding, `2` usage, RPC or replay-cache error. Nothing is sent unless you pass a send flag to `prove`; `prove` with no flags is a dry run.

**Verify this submission (keyless).** `scripts/reproduce.sh offline` (no network), `node dist/cli.js prove --verify evidence --replay evidence/rpc-cache` (offline, 0 live requests) and `npm run verify-boundaries` (the same gates, re-read live) check the committed run. Nothing to set.

**Reproduce with your own accounts.** The boundary run needs two accounts granted on the sponsor with quota budget, and native PROS on A (A pays its own declined txs). Export `PHAROS_ADDR_A` and `PHAROS_ADDR_B` (public addresses) and run `node dist/cli.js prove`: a read-only preflight and dry-run plan. With addresses that are not granted it exits 1 and says why, with `PROBLEM:` lines: not granted on the sponsor (one per account), `run(1)` cannot be sized (it fails with `payer` even at the gas cap), and, if A's native balance is below the plan's worst-case sender-paid fees, a line saying so (B pays no fees in the plan); that is the expected answer for a fresh wallet, not a crash. Sending needs `PHAROS_KEY_A` and `PHAROS_KEY_B` in the process environment (the CLI never reads a `.env` file: `set -a; source ./my.env; set +a`, names in `.env.example`, never committed) and is the only mutating path (`prove --broadcast`, refused a second time without `--force`, with per-account quota caps in `src/prove/budget.ts`).

**For agents:** [`SKILL.md`](SKILL.md) maps each question to its command, with the exit paths.

**As a library.** The read-only engine is importable (`src/index.ts`; nothing exported signs or sends):

```ts
import { Rpc, Chain, runAudit, runTxAudit, CHALLENGE_SPONSOR, REGISTRY_DEFAULT } from 'settleprove';
const rpc = new Rpc({ url: 'https://atlantic.dplabs-internal.com' });
const res = await runAudit({ chain: new Chain(rpc), sponsor: CHALLENGE_SPONSOR, registry: REGISTRY_DEFAULT, from: 34256218, to: 34256300 });
console.log(res.summary.matched, res.summary.cleanStatement);
```

Install from GitHub: `npm install github:edycutjong/settleprove` (its `prepare` script compiles `dist/` on install).

## 🧪 Testing & CI

```bash
npm test                 # builds, then vitest: 165 tests, offline
npm run typecheck
scripts/reproduce.sh offline
```

CI (`.github/workflows/ci.yml`) runs exactly these on every push, on Node 22 and 24, with no keys and no network access needed by the reproduce step. `test/claims.test.ts` pins the branches the committed evidence does not reach: a decline is "paid by the sender" only when its balance equation closed, an unpriced row never prints `= 0 wei`, an empty range is never "reconciled", and an RPC refusal is never read as a revert.

## 📁 Project Structure

```text
src/        index.ts (library entry), cli.ts, engine.ts, classify.ts, reconcile.ts, report.ts, codec53.ts, rpc.ts, chain.ts, sizer.ts, txmode.ts, prove/
test/       vitest suites (11 files) plus synthetic fixtures
scripts/    reproduce.sh, recompute-block.mjs, cast-crosscheck.mjs, probe-isolation.mjs, kill-tests/
evidence/   committed outputs, rpc-cache for offline replay, send-ledger.json, snapshots
docs/       FEE-ATTRIBUTION, FINDINGS, DX-NOTES, BOUNDARY-COVERAGE, VS-STARTER-KIT
```

## 📄 License

Apache-2.0, see [`LICENSE`](LICENSE).

## 🙏 Acknowledgments

The public [starter kit](https://github.com/code-tsao/pharos-sponsored-tx-challenge-starter-kit) and the type-`0x53` EIP text were the references for the wire format and the contract ABIs; no code from the kit is used.
