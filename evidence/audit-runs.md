# Audit runs over the real Atlantic traffic (read-only, no keys, no quota)

Both runs are `settleprove audit` against the ChallengeSponsor `0xfa219F1493D5ee63cEbC266327E40F0A299D431B` on Pharos Atlantic (chain 688689), recorded live once into `evidence/rpc-cache` (`--cache-dir`), then re-rendered offline from that cache with the network blocked (`PHAROS_RPC_URL=http://127.0.0.1:9 ... --replay evidence/rpc-cache`). The text, JSONL and header files in this folder are the offline renders; `*.live-header.txt` is the header of the live recording run.

| | pinned window | later range |
|---|---|---|
| command | `node dist/cli.js audit --from-block 34256218 --to-block 34360217 --cache-dir evidence/rpc-cache --jsonl evidence/audit-pinned-window.jsonl` | `node dist/cli.js audit --from-block 34360218 --to-block 34482000 --cache-dir evidence/rpc-cache --jsonl evidence/audit-later-range.jsonl` |
| blocks scanned / with `QuotaReserved` | 104,000 / 85 | 121,783 / 75 |
| sponsor-naming or reserving txs | 86 = 48 `SPONSORED_OK` + 35 `APPROVED_TARGET_REVERTED` + 3 `RESERVED_WITHOUT_SPONSORED_TX` | 76 = 56 `SPONSORED_OK` + 20 `APPROVED_TARGET_REVERTED` |
| blocks with sponsored fees `MATCHED` | 82 / 82 (+ 3 blocks with `owed = 0`: the direct `willPay` calls, vault delta 0) | 75 / 75 |
| vault charged vs fee obligations (wei) | 2,842,955,000,000,000 = 2,842,955,000,000,000 | 2,603,556,000,000,000 = 2,603,556,000,000,000 |
| reserved by sponsored txs (wei) | 58,176,152,000,000,000 | 36,527,241,800,000,000 |
| reserved-to-obligation ratio (sponsored only) | 20.5x | 14.0x |
| direct `willPay` reservations | 3 (994,770,000,000,000 wei, settle nothing) | 0 |
| `UNEXPLAINED` / `NOT_RECONCILABLE` / `PARTIAL_DEBIT` blocks, budget-book rows, `UNRESOLVED` rows | 0 / 0 / 0, 0, 0 | 0 / 0 / 0, 0, 0 |
| declines found (they sit outside the activity blocks) | 0 | 0 |
| tiers | 86 `VERIFIED` | 76 `VERIFIED` |
| live recording | 906 requests including retries, about 10 minutes (client limit 450 per 5 minutes) | 805 requests including retries, about 10 minutes |

Reading it honestly:

- The vault book closes to the wei in every block with a sponsored fee: `lockedBalanceOf(sponsor)` at N-1 minus at N equals the sum of `gasUsed x effectiveGasPrice` of the approved txs in N. This reproduces, with the engine, the hand measurement the planning memo made on 11 Dec for the pinned window (85 activity blocks, 83 sponsored approvals of which 35 target-reverted, 3 direct `willPay`, sum reserved 59,170,922,000,000,000 wei = 58,176,152,000,000,000 + 994,770,000,000,000, fee obligations 2,842,955,000,000,000 wei).
- The ratio is a property of the traffic it covers, not of the sponsor: 20.5x in the pinned window, 14.0x in the later range, and individual txs range from 1.2x (a builder who already signs tightly) to 43.8x. It says nothing about traffic outside these two ranges.
- A decline needs its block to be named (`--blocks`), because declines emit no log; both ranges show 0 declines in activity blocks.
- Independent check: `scripts/recompute-block.mjs` (raw JSON-RPC + bigint, imports nothing from `src/`) recomputed 6 pinned-window blocks (`recompute-check-pinned.txt`) and 4 later-range blocks (`recompute-check-later.txt`); all 10 AGREE with the engine, including an approved-revert block and a two-tx block. This is a sample, not the whole range.
- Replay: for both ranges a second offline render was compared with `cmp` against the committed text output and was byte-identical; the pinned-window live recording's stdout was also byte-identical to its first offline replay (the only later differences are the footer wording changed after code review: coverage and doc-vs-chain wording, and the `next` line choosing a succeeding call).

`size` and the `prove` dry run read the head and the live sponsor, so they cannot be replayed; their captured output is `size-T0.txt` / `size-T0.json` (T0 for account B, fee obligation anchored to the receipt of `0x62cbe53c...be6a`) and `prove-dryrun.txt` / `plan-dryrun-P1b.json`, each with its head block.
