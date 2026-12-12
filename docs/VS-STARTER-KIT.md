# What the public starter kit already ships, and what this repo adds

The kit is `code-tsao/pharos-sponsored-tx-challenge-starter-kit`, read at commit `9e5d8d65ab04525ca082cc3f1d99bc3fba689e9d` (the commit DX-NOTES row 2 uses). It is credited by link; none of its code is copied here (it has no LICENSE file, and this repo reimplements the codec and the readers from the EIP text and the published ABIs).

Left column: what the kit contains, with the file it comes from. Right column: what this repo does that the kit does not. "Not in the kit" means only that a grep of that commit's `lib/*.mjs`, `scripts/lab.mjs`, `challenges/*.mjs` and `tracks/**` found no such code; the grep results are listed at the bottom so a reviewer can repeat them.

| area | the kit ships | this repo adds | where |
|---|---|---|---|
| One transaction | `./lab inspect <hash>`: envelope, `willPay` log and settlement layers for ONE hash (`scripts/lab.mjs:42,750-757`, `lib/forensics.mjs:276`) | `audit --tx <hash...>` re-derives the tx hash and sender from the RPC's own fields, names who paid, how much quota was debited and why, and prints the reservation-versus-settlement pair for two hashes | `src/txmode.ts`, `evidence/audit-tx-boundaries.txt` |
| Many blocks | no match in the grep below: no `eth_getLogs` call and no loop over blocks in the paths searched | `audit --from-block N --to-block M`: discovers the sponsor's activity by its `QuotaReserved` logs, then per block joins receipts (`gasUsed x effectiveGasPrice` per payer) against the vault's `lockedBalanceOf` at N-1 and N and the per-sender budget and balance; one verdict per block (`MATCHED`, `EXPLAINED_DELTA`, `UNEXPLAINED`) | `src/engine.ts`, `src/reconcile.ts`, `evidence/audit-runs.md` |
| Gas sizing | `lib/gas_sizer.mjs`: `eth_estimateGas` x `estimateBufferBps` 12000 (1.20x) and a fee cap from `eth_gasPrice` / `config.atlantic.json` | `size`: the smallest gas that succeeds with the `payer` field set, a measured margin, the sponsor's own `maxGasPriceOf` cap, the reservation both ways, and a `checkPayment` result for each | `src/sizer.ts`, `src/size-cli.ts`, `evidence/size-T0.txt` |
| Quantifying the reservation gap | states the rule in prose (README rule 2) | measures it on the sponsor's real traffic and prints it as a ratio with the pinned block range | `docs/FINDINGS.md`, `evidence/audit-runs.md` |
| Boundary katas | `challenges/01` and `02` carry `TODO_BUILDER` markers where the builder supplies the payloads and the ledger invariants (`challenges/01-...mjs:37,59`, `challenges/02-...mjs:39`) | a frozen, capped plan (T0-T6), the sends, and a keyless `prove --verify` that re-reads every recorded tx and re-classifies it | `src/prove/`, `SUBMISSION_PROOF.md` |
| Reviewer reproduction | `./lab proof-pack` writes a `SUBMISSION_PROOF.md` from the builder's own run (so the file itself is not new) | the same file name rendered by `prove --proof`; what is added is an offline `--replay` mode over a committed RPC cache, so a reviewer with no network and no keys gets a byte-identical render (`scripts/reproduce.sh offline`) | `scripts/reproduce.sh`, `evidence/rpc-cache/` |
| Read-only isolation previews | the katas send the spoof and tamper transactions (`challenges/01`) | `scripts/probe-isolation.mjs`: the C-spoof and over-cap gas cases as `checkPayment` previews with no send and no quota, replayable offline (`docs/BOUNDARY-COVERAGE.md`) |
| Evidence tiers | n/a | every row is `VERIFIED`, `INFERRED` or `UNOBSERVABLE`, and a block the registry cannot settle-check says `UNOBSERVABLE` instead of guessing | `src/classify.ts`, `docs/FEE-ATTRIBUTION.md` |

## What this repo does NOT claim

- It is not a replacement for `./lab`: the kit's warmup, activation and probe commands stay the way to get accounts started, and the kit's decline-versus-revert labelling for one transaction (README rule 3) is the same observation this repo makes (FINDINGS row 2).
- The reservation gap is documented by the kit (README rule 2). This repo measures it; it is not a discovered bug.
- The ratios in FINDINGS describe the two pinned block ranges, not "every builder": some individual transactions in the later range already sign near 1.2x.

## Grep record (repeat in a clone of the kit at 9e5d8d65)

```bash
git clone https://github.com/code-tsao/pharos-sponsored-tx-challenge-starter-kit kit && cd kit && git checkout 9e5d8d65ab04525ca082cc3f1d99bc3fba689e9d
grep -rn 'getLogs' lib scripts/lab.mjs challenges tracks   # no output
grep -n 'TODO_BUILDER' challenges/*.mjs                    # the katas' open slots
grep -n 'estimateBufferBps' config.atlantic.json           # 12000
```
