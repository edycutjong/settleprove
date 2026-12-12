import type { Hex } from './types.js';

export const big = (h: string | undefined | null): bigint => (h === undefined || h === null || h === '0x' ? 0n : BigInt(h));
export const num = (h: string): number => Number(BigInt(h));
export const lower = (a: string): string => a.toLowerCase();
export const sameAddr = (a: string | null | undefined, b: string): boolean => a !== null && a !== undefined && a.toLowerCase() === b.toLowerCase();

/** `34266000000000` -> `34_266_000_000_000` (right-alignment is the caller's job). */
export function groupWei(v: bigint | string): string {
  const s = v.toString();
  const neg = s.startsWith('-');
  const d = neg ? s.slice(1) : s;
  const out: string[] = [];
  for (let i = d.length; i > 0; i -= 3) out.unshift(d.slice(Math.max(0, i - 3), i));
  return (neg ? '-' : '') + out.join('_');
}

export const short = (h: string, n = 8): string => h.slice(0, 2 + n);
export const addrShort = (a: string): string => `${a.slice(0, 6)}...${a.slice(-4)}`;

/** Decimal ratio a/b rounded half-up to one decimal place, computed with bigint (no floats). */
export function ratio1dp(a: bigint, b: bigint): string | null {
  if (b === 0n) return null;
  const t = (a * 20n + b) / (2n * b); // round-half-up(a*10/b)
  return `${t / 10n}.${t % 10n}`;
}

export const topicAddr = (t: string): Hex => `0x${t.slice(-40)}` as Hex;

export function pad32(h: string): string {
  return h.replace(/^0x/, '').padStart(64, '0');
}

/** Wei -> PROS string with 9 decimals (for --ci beside the exact wei). */
export function pros(wei: bigint): string {
  const s = wei.toString().padStart(19, '0');
  return `${s.slice(0, -18)}.${s.slice(-18, -9)}`;
}

export const jsonReplacer = (_k: string, v: unknown): unknown => (typeof v === 'bigint' ? v.toString() : v);
