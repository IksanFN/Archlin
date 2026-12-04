import { defineConfig } from 'tsdown';

export default defineConfig({
  entry: { sw: 'src/sw/service-worker.ts' },
  format: 'iife',
  platform: 'browser',
  target: 'es2022',
  outDir: 'public',
  clean: false,
  dts: false,
  outputOptions: { entryFileNames: 'sw.js' },
  noExternal: [/.*/],
});
