/** End-to-end CLI behaviour through `node dist/cli.js` (run `npm run build` first, as the README says). */
import { spawnSync } from 'node:child_process';
import { cpSync, existsSync, mkdtempSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const ROOT = join(import.meta.dirname, '..');
const CLI = join(ROOT, 'dist', 'cli.js');
const FIX = join(ROOT, 'fixtures', 'blocks-cache');
const BLOCKS = '34256368,34256492,34277324,34298018,34314875,34449210,34480154';
// the network is blocked: any live request would fail to connect
const OFFLINE = { ...process.env, PHAROS_RPC_URL: 'http://127.0.0.1:9', NO_COLOR: '1' };
const run = (args: string[], env: NodeJS.ProcessEnv = OFFLINE) => spawnSync('node', [CLI, ...args], { cwd: ROOT, env, encoding: 'utf8' });

describe('cli', () => {
  it('dist is built', () => {
    expect(existsSync(CLI), 'run `npm run build` before `npm test`').toBe(true);
  });

  it('offline --replay reproduces stdout byte for byte, twice, with the network blocked (exit 0)', () => {
    const a = run(['audit', '--blocks', BLOCKS, '--replay', FIX]);
    const b = run(['audit', '--blocks', BLOCKS, '--replay', FIX]);
    expect(a.status).toBe(0);
    expect(a.stdout).toBe(b.stdout);
    expect(a.stdout).toMatch(/vault book +3\/3 blocks with sponsored fees MATCHED/);
    expect(a.stderr).toMatch(/REPLAY \d+ cache hits/); // provenance lives in the stderr header only
    expect(a.stdout).not.toMatch(/REPLAY|LIVE/);
  });

  it('--ci prints JSONL: one record per line, wei as decimal strings, the summary last', () => {
    const r = run(['audit', '--blocks', BLOCKS, '--replay', FIX, '--ci']);
    expect(r.status).toBe(0);
    const lines = r.stdout.trim().split('\n').map((l) => JSON.parse(l));
    expect(lines.at(-1).kind).toBe('summary');
    expect(lines.filter((l) => l.kind === 'tx').length).toBe(7);
    expect(typeof lines.find((l) => l.kind === 'block').chargedWei).toBe('string');
    expect(r.stderr).toBe('');
  });

  it('a cache miss exits 2, lists the miss, prints no footer and never goes live', () => {
    const dir = mkdtempSync(join(tmpdir(), 'sp-cli-'));
    cpSync(FIX, dir, { recursive: true });
    const f = join(dir, 'requests.jsonl');
    const kept = readFileSync(f, 'utf8').split('\n').filter((l) => l && !l.includes('eth_getBlockReceipts'));
    writeFileSync(f, kept.join('\n') + '\n');
    const r = run(['audit', '--blocks', BLOCKS, '--replay', dir]);
    expect(r.status).toBe(2);
    expect(r.stderr).toMatch(/replay cache miss \(fails closed/);
    expect(r.stderr).toMatch(/block 34256368: eth_getBlockReceipts/);
    expect(r.stdout).toBe('');
  });

  it('usage errors exit 2 with a message', () => {
    expect(run(['audit']).status).toBe(2);
    expect(run(['audit', '--from-block', 'x', '--to-block', '5']).stderr).toMatch(/decimal block number/);
    expect(run(['audit', '--from-block', '9', '--to-block', '5']).stderr).toMatch(/below/);
    expect(run(['audit', '--sponsor', '0x12', '--from-block', '1', '--to-block', '2']).stderr).toMatch(/20-byte/);
    expect(run(['nonsense']).status).toBe(2);
    expect(run(['--help']).status).toBe(0);
  });

  it('prove needs only public addresses; the send modes refuse without a matching key', () => {
    const noEnv = { ...OFFLINE, PHAROS_ADDR_A: '', PHAROS_ADDR_B: '' };
    const r = run(['prove'], noEnv);
    expect(r.status).toBe(2);
    expect(r.stderr).toMatch(/PHAROS_ADDR_A and PHAROS_ADDR_B/);
    for (const flag of ['--broadcast', '--no-send']) {
      // signing modes need a key that controls the public address: refused before any network call
      const x = run(['prove', flag], { ...OFFLINE, PHAROS_ADDR_A: '0xcdE6760ad0b4fF52Bcf626A35299C6808d935E57', PHAROS_ADDR_B: '0x3C7f88Bd88b7b0e52AdcCa7AA15c62bBD23c9910', PHAROS_KEY_A: '', PHAROS_KEY_B: '' });
      expect(x.status).toBe(2);
      expect(x.stderr).toMatch(/PHAROS_KEY_A is not set/);
    }
    expect(run(['prove', '--broadcast', '--no-send']).status).toBe(2);
  });

  it('the read-only commands never reference a private key variable (only codec53 signing and prove/send.ts do)', () => {
    const walk = (d: string): string[] => readdirSync(d).flatMap((n) => (statSync(join(d, n)).isDirectory() ? walk(join(d, n)) : [join(d, n)]));
    const offenders = walk(join(ROOT, 'src')).filter((p) => p.endsWith('.ts') && /PHAROS_KEY|privateKey/i.test(readFileSync(p, 'utf8')) && !p.endsWith('codec53.ts') && !p.endsWith('send.ts'));
    expect(offenders).toEqual([]);
  });
});
