// scratch RPC helper: raw JSON-RPC, logs every request/response to raw.jsonl
import { appendFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
const here = dirname(fileURLToPath(import.meta.url));
export const RPC = 'https://atlantic.dplabs-internal.com';
let id = 1;
export async function call(method, params = [], tag = '') {
  const body = { jsonrpc: '2.0', id: id++, method, params };
  let res, txt;
  for (let a = 0; a < 4; a++) {
    res = await fetch(RPC, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
    txt = await res.text();
    if (res.status !== 429) break;
    await new Promise(r => setTimeout(r, 5000 * (a + 1)));
  }
  let json; try { json = JSON.parse(txt); } catch { json = { parseError: txt.slice(0, 300) }; }
  appendFileSync(join(here, 'raw.jsonl'), JSON.stringify({ t: new Date().toISOString(), tag, http: res.status, request: body, response: json }) + '\n');
  return json;
}
export const hex = n => '0x' + BigInt(n).toString(16);
export const pad32 = a => a.toLowerCase().replace('0x', '').padStart(64, '0');
if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const [m, ...p] = process.argv.slice(2);
  console.log(JSON.stringify(await call(m, p.map(x => { try { return JSON.parse(x); } catch { return x; } })), null, 1));
}
