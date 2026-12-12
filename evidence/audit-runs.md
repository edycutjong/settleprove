# Audit runs over the real Atlantic traffic (read-only, no keys, no quota)

Both runs are `settleprove audit` against the ChallengeSponsor `0xfa219F1493D5ee63cEbC266327E40F0A299D431B` on Pharos Atlantic (chain 688689), recorded live once into `evidence/rpc-cache` (`--cache-dir`), then rendered offline from that cache with the network blocked (`PHAROS_RPC_URL=http://127.0.0.1:9 ... --replay evidence/rpc-cache` instead of `--cache-dir`). The text, JSONL and `*.header.txt` files in this folder are those offline renders; `*.live-header.txt` is the header the live recording run printed (the live stdout was not kept; the renders were regenerated from the cache).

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
| declines in activity blocks (declines elsewhere were not scanned: they emit no log) | 0 | 0 |
| tiers | 86 `VERIFIED` | 76 `VERIFIED` |
| live recording | 906 requests including retries (client limit 450 per 5 minutes, so at least about 10 minutes) | 805 requests including retries (at least about 5 minutes) |

Reading it honestly:

- The vault book closes to the wei in every block with a sponsored fee: `lockedBalanceOf(sponsor)` at N-1 minus at N equals the sum of `gasUsed x effectiveGasPrice` of the approved txs in N. For the pinned window the engine's sums equal the day-0 hand measurement kept in `kill-tests.json` (`sumReservedWei_all86Events` 59,170,922,000,000,000 wei = 58,176,152,000,000,000 sponsored + 994,770,000,000,000 direct `willPay`; the hand count has 86 events = 83 sponsored + 3 direct, and the engine splits the 83 into 48 `SPONSORED_OK` + 35 `APPROVED_TARGET_REVERTED`).
- The ratio is a property of the traffic it covers, not of the sponsor: 20.5x in the pinned window, 14.0x in the later range, and individual txs range from 1.2x (16 txs in the later range already carry a tight gas limit and a 1 gwei fee cap) to 43.8x. It says nothing about traffic outside these two ranges.
- A decline needs its block to be named (`--blocks`), because declines emit no log, so the audit cannot see one outside an activity block: the 0 above is a count inside activity blocks, not a statement that no declines exist (one real decline, `0xfa9ebef3...`, sits in block 34,449,210 inside the later range's span; `audit-decline-34449210.txt` is the render of `audit --blocks 34449210` over the committed fixture cache: `DECLINED_SENDER_PAID`, sender-paid 27,399,000,000,000 wei (its `VERIFIED` tier is asserted by `test/engine.test.ts`, the text ledger shows a tier only when it is not `VERIFIED`); the day-0 read is `kill-tests.json` K8).
- Independent check: `scripts/recompute-block.mjs` (raw JSON-RPC + bigint, imports nothing from `src/`, viem only for keccak) recomputed 6 pinned-window blocks (`recompute-check-pinned.txt`) and 4 later-range blocks (`recompute-check-later.txt`); all 10 AGREE with the engine, including an approved-revert block and a two-tx block. This is a sample, not the whole range.
- Replay: `replay-cmp.txt` holds the commands and the `cmp` results of a second offline render of both ranges against the committed text and JSONL output (all IDENTICAL, stdout only: provenance sits in the stderr header).

`size` and the `prove` dry run read the head and the live sponsor, so they cannot be replayed; their captured output is `size-T0.txt` (head 34,483,145) and `size-T0.json` (head 34,483,156; a second invocation of the same command with `--ci`), T0 for account B with the fee obligation anchored to the receipt of `0x62cbe53c...be6a`, and `prove-dryrun.txt` / `plan-dryrun-P1b.json` (head 34,483,166).
