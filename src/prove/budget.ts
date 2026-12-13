/**
 * Quota caps for the boundary run, as constants and pure checks. The dry-run planner reports a plan that breaks a cap
 * (exit 1), and `checkCaps` is what `send.ts` must pass before and during a broadcast.
 */
export const CAPS = {
  /** type-0x53 sends T0-T5 */
  sponsored53: 6,
  /** type-0x2 direct willPay (T6) */
  direct: 1,
  /** nonce-consuming txs in total (--max-sends 7; T0' counts and displaces T4, then T3) */
  totalSends: 7,
  /** approved reservations from sponsored txs */
  approvedReservations: 4,
  /** sum of worst-case reservedWei taken from A / B (20% of their 2e16 / 1e16 wei budgets) */
  reservedWeiA: 4_000_000_000_000_000n,
  reservedWeiB: 2_000_000_000_000_000n,
  /** chain-derived guards on nonce deltas since the earliest snapshot */
  nonceDeltaA: 6,
  nonceDeltaB: 2,
  nonceDeltaTotal: 7,
} as const;

export type Account = 'A' | 'B' | 'C';

export interface CapSend {
  id: string;
  account: Account;
  kind: '0x53' | '0x2';
  /** counted as an approved reservation when it is expected to be approved (T0, T1, T3, T4) */
  expectApproved: boolean;
  /** gasLimit x maxFeePerGas of the reservation, counted even for an expected decline (a decline that is approved IS that reservation) */
  reserveWorstCaseWei: bigint;
}

export interface CapReport {
  ok: boolean;
  violations: string[];
  counts: { sponsored53: number; direct: number; total: number; approved: number };
  reservedWei: { A: bigint; B: bigint; C: bigint };
}

export function checkCaps(sends: CapSend[]): CapReport {
  const violations: string[] = [];
  const counts = {
    sponsored53: sends.filter((s) => s.kind === '0x53').length,
    direct: sends.filter((s) => s.kind === '0x2').length,
    total: sends.length,
    approved: sends.filter((s) => s.kind === '0x53' && s.expectApproved).length,
  };
  const reservedWei = { A: 0n, B: 0n, C: 0n };
  for (const s of sends) reservedWei[s.account] += s.reserveWorstCaseWei;
  if (counts.sponsored53 > CAPS.sponsored53) violations.push(`${counts.sponsored53} type-0x53 sends > cap ${CAPS.sponsored53}`);
  if (counts.direct > CAPS.direct) violations.push(`${counts.direct} direct willPay sends > cap ${CAPS.direct}`);
  if (counts.total > CAPS.totalSends) violations.push(`${counts.total} nonce-consuming sends > cap ${CAPS.totalSends}`);
  if (counts.approved > CAPS.approvedReservations) violations.push(`${counts.approved} approved reservations > cap ${CAPS.approvedReservations}`);
  if (reservedWei.A > CAPS.reservedWeiA) violations.push(`A worst-case reservation ${reservedWei.A} wei > cap ${CAPS.reservedWeiA}`);
  if (reservedWei.B > CAPS.reservedWeiB) violations.push(`B worst-case reservation ${reservedWei.B} wei > cap ${CAPS.reservedWeiB}`);
  if (sends.some((s) => s.account === 'C')) violations.push('a send from account C is not planned (bonus only, not built)');
  return { ok: violations.length === 0, violations, counts, reservedWei };
}

/** C is null when the baseline snapshot did not record account C (then its nonce is not compared). */
export interface NonceBaseline { A: bigint; B: bigint; C: bigint | null }

/** Chain-derived guard (used by the send path, unit-tested here): nonce deltas since the earliest snapshot for these accounts (a reviewer's accounts have their own). */
export function checkNonceDeltas(baseline: NonceBaseline, now: NonceBaseline): string[] {
  const dA = Number(now.A - baseline.A);
  const dB = Number(now.B - baseline.B);
  const out: string[] = [];
  // a nonce below the baseline means the baseline is not this chain state: refuse rather than read it as headroom
  if (dA < 0 || dB < 0) out.push(`nonce below the baseline snapshot (A ${dA}, B ${dB}): the baseline does not describe this chain state`);
  if (dA > CAPS.nonceDeltaA) out.push(`A nonce moved ${dA} since the baseline snapshot (cap ${CAPS.nonceDeltaA})`);
  if (dB > CAPS.nonceDeltaB) out.push(`B nonce moved ${dB} since the baseline snapshot (cap ${CAPS.nonceDeltaB})`);
  if (dA + dB > CAPS.nonceDeltaTotal) out.push(`A+B nonce delta ${dA + dB} > cap ${CAPS.nonceDeltaTotal}`);
  if (baseline.C !== null && now.C !== null && now.C !== baseline.C) out.push('account C sent a transaction since the baseline snapshot');
  return out;
}
