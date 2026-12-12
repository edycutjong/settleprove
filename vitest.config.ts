import { defineConfig } from 'vitest/config';

// The CLI tests spawn `node dist/cli.js` (and the reproduce script spawns several); on a loaded machine the 5 s default flakes.
export default defineConfig({ test: { testTimeout: 30_000 } });
