#!/usr/bin/env node
/**
 * settleprove CLI entry. This build ships the scaffold only: the reconciliation commands (`audit`, `size`,
 * `prove`) are built next and exit 2 with an explicit "not implemented" message
 * rather than printing placeholder output.
 */
const PLANNED = ['audit', 'size', 'prove'] as const;

function main(argv: string[]): number {
  const [cmd] = argv;
  if (cmd === undefined || cmd === '--help' || cmd === '-h') {
    const out = cmd === undefined ? console.error : console.log;
    out('settleprove - read-only fee-attribution reconciler for Pharos type-0x53 sponsored transactions\n');
    out('commands: ' + PLANNED.join(' | ') + '  (not implemented in this build yet)');
    return cmd === undefined ? 2 : 0;
  }
  if (cmd === '--version' || cmd === '-v') {
    console.log('0.1.0');
    return 0;
  }
  if ((PLANNED as readonly string[]).includes(cmd)) {
    console.error(`settleprove ${cmd}: not implemented in this build yet`);
    return 2;
  }
  console.error(`settleprove: unknown command "${cmd}"`);
  return 2;
}

process.exitCode = main(process.argv.slice(2));
