import { describe, expect, it } from 'vitest';
import { CAPS, checkCaps, checkNonceDeltas, type CapSend } from '../src/prove/budget.js';

const s = (id: string, account: 'A' | 'B', kind: '0x53' | '0x2', approved: boolean, wei: bigint): CapSend => ({ id, account, kind, expectApproved: approved, reserveWorstCaseWei: wei });
const GOOD: CapSend[] = [
  s('T0', 'B', '0x53', true, 2_000_000_000_000n), s('T1', 'A', '0x53', true, 100_000_000_000_000n), s('T6', 'A', '0x2', false, 21_000_000_000_000n),
  s('T2', 'A', '0x53', false, 100_000_000_000_000n), s('T5', 'A', '0x53', false, 100_000_000_000_000n), s('T3', 'A', '0x53', true, 1_500_000_000_000_000n), s('T4', 'A', '0x53', true, 100_000_000_000_000n),
];

describe('quota caps (build-plan section 2)', () => {
  it('the planned T0-T6 set passes: 6 x 0x53 + 1 direct = 7 sends, 4 approved reservations', () => {
    const r = checkCaps(GOOD);
    expect(r.violations).toEqual([]);
    expect(r.counts).toEqual({ sponsored53: 6, direct: 1, total: 7, approved: 4 });
    expect(r.reservedWei.A).toBeLessThanOrEqual(CAPS.reservedWeiA);
  });
  it('an 8th send, a 5th approval, a 7th sponsored tx, a second direct call or a C send are refused', () => {
    expect(checkCaps([...GOOD, s('T7', 'A', '0x53', false, 1n)]).violations.length).toBeGreaterThan(0);
    expect(checkCaps([...GOOD.slice(0, 6), s('T8', 'A', '0x2', false, 1n)]).violations.join()).toMatch(/direct/);
    expect(checkCaps(GOOD.map((x) => (x.id === 'T5' ? { ...x, expectApproved: true } : x))).violations.join()).toMatch(/approved reservations/);
    expect(checkCaps([...GOOD.slice(0, 4), { ...GOOD[0]!, id: 'X', account: 'C' }]).violations.join()).toMatch(/account C/);
  });
  it('counts an expected decline at its worst case: A over 4e15 wei is refused', () => {
    const r = checkCaps(GOOD.map((x) => (x.id === 'T5' ? { ...x, reserveWorstCaseWei: 3_000_000_000_000_000n } : x)));
    expect(r.ok).toBe(false);
    expect(r.violations.join()).toMatch(/A worst-case reservation/);
  });
  it('B is capped at 2e15 wei', () => {
    expect(checkCaps([s('T0', 'B', '0x53', true, 2_000_000_000_000_001n)]).violations.join()).toMatch(/B worst-case/);
  });
  it('chain-derived nonce guard: A > 6, B > 2, A+B > 7 or any C send stops the run', () => {
    const base = { A: 1n, B: 1n, C: 1n };
    expect(checkNonceDeltas(base, { A: 7n, B: 2n, C: 1n })).toEqual([]); // A +6, B +1 = 7 sends
    expect(checkNonceDeltas(base, { A: 7n, B: 3n, C: 1n }).join()).toMatch(/A\+B nonce delta 8/); // T0' displaces T4/T3, so A 6 + B 2 never coexists
    expect(checkNonceDeltas(base, { A: 8n, B: 1n, C: 1n }).join()).toMatch(/A nonce/);
    expect(checkNonceDeltas(base, { A: 1n, B: 4n, C: 1n }).join()).toMatch(/B nonce/);
    expect(checkNonceDeltas(base, { A: 7n, B: 3n, C: 2n }).join()).toMatch(/account C/);
    expect(checkNonceDeltas({ A: 0n, B: 0n, C: 0n }, { A: 5n, B: 2n, C: 0n })).toEqual([]);
  });
});
