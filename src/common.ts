import { DEFAULT_RPC_URL } from './rpc.js';
import type { Hex } from './types.js';

/** A user mistake (bad flag, missing env): exit 2 with the message, no stack. */
export class Usage extends Error {}

export const isAddr = (s: string): s is Hex => /^0x[0-9a-fA-F]{40}$/.test(s);
export const isHex = (s: string): s is Hex => /^0x([0-9a-fA-F]{2})*$/.test(s);

/** Only the public endpoint's host is ever printed; a custom URL may carry an API key and is shown as `<custom>`. */
export function rpcLabel(url: string | undefined): string {
  if (!url || url === DEFAULT_RPC_URL) return new URL(DEFAULT_RPC_URL).host;
  return '<custom>';
}
