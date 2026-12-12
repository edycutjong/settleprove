Scratch scripts that produced evidence/kill-tests.json (day 0, 2026-12-12). Read-only JSON-RPC against the
public Atlantic endpoint; each call is appended to raw.jsonl next to the script. They are kept so a
reviewer can see exactly which requests were made. They are not part of the product (the product is src/).
Run from this directory, e.g.:  node k0.mjs   |   node spot.mjs 34256492   |   node k5.mjs
(k4.mjs makes ~190 requests; mind the 500 requests / 5 min public cap.)
