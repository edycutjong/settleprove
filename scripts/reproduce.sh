#!/usr/bin/env bash
# Reproduce the committed evidence. Needs Node 20+ and a built checkout (`npm ci && npm run build`).
#   scripts/reproduce.sh offline   no network, no keys: every committed output is re-rendered from evidence/rpc-cache and
#                                  compared byte for byte (PHAROS_RPC_URL points at a closed port, so any live request fails)
#   scripts/reproduce.sh live      reads the chain: the boundary verifier and one `audit --tx` over the committed hashes
# Exit 0 only if every comparison is identical.
set -euo pipefail
cd "$(dirname "$0")/.."
mode="${1:-offline}"
[ -f dist/cli.js ] || { echo "dist/cli.js is missing: run \`npm ci && npm run build\` first" >&2; exit 2; }
export NO_COLOR=1
CLI="node dist/cli.js"
CACHE=evidence/rpc-cache
HASHES=$(node -e "console.log(JSON.parse(require('fs').readFileSync('evidence/send-ledger.json','utf8')).sends.map(s=>s.hash).join(' '))")
BLOCKS=$(node -e "console.log(JSON.parse(require('fs').readFileSync('evidence/range.json','utf8')).blocks.join(','))")
fail=0
PROOF_TMP=$(mktemp)
trap 'rm -f "$PROOF_TMP"' EXIT
same() { # same <label> <expected-file> <command...>   compares the command's stdout with the file
  local label="$1" expected="$2"; shift 2
  local out
  if out=$("$@" 2>/dev/null) && [ "$out" = "$(cat "$expected")" ]; then echo "IDENTICAL  $label"; else echo "DIFFERENT  $label  (vs $expected); first difference:"; diff <(printf '%s\n' "$out") "$expected" | head -4 | cut -c1-200 | sed 's/^/    /'; fail=1; fi
}
case "$mode" in
  offline)
    export PHAROS_RPC_URL=http://127.0.0.1:9
    same "audit pinned window 34,256,218 to 34,360,217" evidence/audit-pinned-window.txt $CLI audit --from-block 34256218 --to-block 34360217 --replay $CACHE
    same "audit later range 34,360,218 to 34,482,000" evidence/audit-later-range.txt $CLI audit --from-block 34360218 --to-block 34482000 --replay $CACHE
    same "audit over the 7 own blocks" evidence/audit-own.txt $CLI audit --blocks "$BLOCKS" --replay $CACHE
    # shellcheck disable=SC2086
    same "audit --tx over the 7 boundary hashes" evidence/audit-tx-boundaries.txt $CLI audit --tx $HASHES --replay $CACHE
    same "prove --verify evidence (all gates)" evidence/verify-live.txt $CLI prove --verify evidence --replay $CACHE
    # the read-only isolation previews (C spoof, gas cap): the addresses and the pinned block come from the committed JSON
    ISO_TMP=$(mktemp)
    eval "$(node -e "const d=JSON.parse(require('fs').readFileSync('evidence/isolation-probes.json','utf8'));console.log('export PHAROS_ADDR_A='+d.accounts.A+' PHAROS_ADDR_B='+d.accounts.B+' PHAROS_ADDR_C='+d.accounts.C+' ISO_BLOCK='+d.block)")"
    if node scripts/probe-isolation.mjs --replay evidence/rpc-cache-isolation --block "$ISO_BLOCK" --out "$ISO_TMP" >/dev/null 2>&1 && cmp -s "$ISO_TMP" evidence/isolation-probes.json; then echo "IDENTICAL  probe-isolation previews (C spoof, gas cap) vs evidence/isolation-probes.json"; else echo "DIFFERENT  probe-isolation previews vs evidence/isolation-probes.json"; fail=1; fi
    rm -f "$ISO_TMP"
    $CLI prove --proof evidence --replay $CACHE --out "$PROOF_TMP" 2>/dev/null
    # the stamp block (client version, head, clock) is a live read: compare everything after it
    strip() { sed '/^## Stamp/,/^_Everything below/d' "$1"; }
    if diff <(strip "$PROOF_TMP") <(strip SUBMISSION_PROOF.md) >/dev/null; then echo "IDENTICAL  prove --proof body vs SUBMISSION_PROOF.md (stamp excluded)"; else echo "DIFFERENT  prove --proof body vs SUBMISSION_PROOF.md"; fail=1; fi
    ;;
  live)
    $CLI prove --verify evidence 2>&1 | tail -3
    # shellcheck disable=SC2086
    $CLI audit --tx $HASHES | tail -1
    ;;
  *) echo "usage: scripts/reproduce.sh offline|live" >&2; exit 2 ;;
esac
exit $fail
