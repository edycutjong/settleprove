# P1c boundary run results (2026-12-12, Atlantic 688689, sponsor ChallengeSponsor 0xfa219F1493D5ee63cEbC266327E40F0A299D431B)

Run: `prove --broadcast` (frozen `plan.json` sha256 f81a58f089abb301795fb77b95fa7e7626361b2bb78f03a81d5a307699081f64, in `send-ledger.json`). Strictly sequential, one own tx per block.
All numbers below are printed by `node dist/cli.js prove --verify evidence` (`evidence/verify-live.txt`) and `audit --blocks ...` (`evidence/audit-own.txt`).

| id | acct | call | block | observed (tier VERIFIED) | tx |
|---|---|---|---|---|---|
| T0 | B | run(1) via sponsor, sized by `size` (37,693 gas x 2 gwei) | 34,483,699 | SPONSORED_OK (B control) | https://atlantic.pharosscan.xyz/tx/0xa4075c6a1f2d0089d44d5c71cbe90d308795e9d721eab625da415cdb76341185 |
| T1 | A | run(0) via sponsor (target reverts) | 34,483,704 | APPROVED_TARGET_REVERTED (status 0, quota reserved, vault owes) | https://atlantic.pharosscan.xyz/tx/0x3e3c74016c1b27f8f444fdf3b98b69f4ce605717f7c532dff300ae3a4d862a12 |
| T6 | A | direct type-0x2 willPay | 34,483,709 | RESERVED_WITHOUT_SPONSORED_TX (reserved 21,000,000,000,000 wei, nothing settles) | https://atlantic.pharosscan.xyz/tx/0x24f7c818e914c5fe8efd3e4c9725135249b97e6e09be322a88bbab81e6038833 |
| T2 | A | run(1) with value 1 | 34,483,714 | DECLINED_SENDER_PAID (included, status 0, no QuotaReserved, A paid 27,399,000,000,000 wei) | https://atlantic.pharosscan.xyz/tx/0xfbb7e9aa58226cbf9f88b49318d0a1adb8876a0c5b1377754ef70a8278bdf5a9 |
| T5 | A | ping() (selector not allowed) | 34,483,719 | DECLINED_SENDER_PAID (A paid 27,983,000,000,000 wei) | https://atlantic.pharosscan.xyz/tx/0x19c0abc7d03257ac7c2beed92022cf3b02b657969b896a125edb7d7ef04a123e |
| T3 | A | run(1) at kit-default sizing (53,477 gas x 10 gwei) | 34,483,724 | SPONSORED_OK, reserved 534,770,000,000,000 wei, obligation 34,266,000,000,000 wei (15.6x) | https://atlantic.pharosscan.xyz/tx/0x1dd67d816308961aca3fdcdf2b371b6a2c86f2d081bbb5c5013aad1751a5c417 |
| T4 | A | the same run(1) at `size` output (37,693 gas x 2 gwei) | 34,483,730 | SPONSORED_OK, reserved 75,386,000,000,000 wei, obligation 34,266,000,000,000 wei (2.2x) | https://atlantic.pharosscan.xyz/tx/0xcb7d98f3657dac3b35e24c697c41bd42bdde3043b9e89fcee62fcab346012f65 |

- Same call, same gas settled (34,266,000,000,000 wei both times): the kit-default sizing reserved 534,770,000,000,000 wei, `size` reserved 75,386,000,000,000 wei (T3 vs T4).
- All 7 own blocks hold exactly one tx; all 7 are MATCHED (vault charged == owed to the wei; 4 sponsored-fee blocks, 3 owed = 0 blocks).
- Declines ARE included on this node and are sender-paid at gasUsed x 1 gwei (the bundled EIP text says a declined tx MUST NOT be included: a documentation-vs-chain row).
- K1b (re-test on T0's own block 34,483,699): PASS, see `kill-tests.json` `K1b_P1c_retest`.
- Offline replay: `prove --verify evidence --replay evidence/rpc-cache` and `audit --blocks ... --replay evidence/rpc-cache` are byte-identical to the live outputs.
