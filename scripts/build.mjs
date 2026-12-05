import {build as esbuild} from 'esbuild';
import {build as viteBuild} from 'vite';
import {cp, mkdir, rm} from 'node:fs/promises';
import {existsSync} from 'node:fs';
import {resolve} from 'node:path';

const root = resolve(import.meta.dirname, '..');

await rm(resolve(root, 'dist'), {recursive: true, force: true});
await mkdir(resolve(root, 'dist/electron'), {recursive: true});
await mkdir(resolve(root, 'dist/cli'), {recursive: true});

// Stage Excalidraw offline font assets before Vite builds so both dev & dist work offline under file://
const excalidrawFontsSrc = resolve(
  root,
  'node_modules/@excalidraw/excalidraw/dist/prod/fonts',
);
const publicExcalidrawFonts = resolve(
  root,
  'src/renderer/public/excalidraw-assets/fonts',
);
if (existsSync(excalidrawFontsSrc)) {
  await mkdir(publicExcalidrawFonts, {recursive: true});
  await cp(excalidrawFontsSrc, publicExcalidrawFonts, {recursive: true});
}

await esbuild({
  entryPoints: [resolve(root, 'src/main/electron/main.ts')],
  outfile: resolve(root, 'dist/electron/main.cjs'),
  bundle: true,
  platform: 'node',
  target: 'node24',
  format: 'cjs',
  define: {'import.meta.url': 'forgeBundleUrl'},
  banner: {
    js: "const forgeBundleUrl = require('node:url').pathToFileURL(__filename).href;",
  },
  sourcemap: true,
  external: [
    'electron',
    'node:sqlite',
    'bufferutil',
    'utf-8-validate',
    '@lydell/node-pty',
  ],
});

await esbuild({
  entryPoints: [resolve(root, 'src/preload/index.ts')],
  outfile: resolve(root, 'dist/electron/preload.cjs'),
  bundle: true,
  platform: 'node',
  target: 'node24',
  format: 'cjs',
  sourcemap: true,
  external: ['electron'],
});

await esbuild({
  entryPoints: [resolve(root, 'src/cli/harnessless.ts')],
  outfile: resolve(root, 'dist/cli/harnessless.mjs'),
  bundle: true,
  platform: 'node',
  target: 'node24',
  format: 'esm',
  banner: {
    js: '#!/usr/bin/env node',
  },
  sourcemap: true,
  external: ['node:sqlite', '@lydell/node-pty'],
});

await viteBuild({
  configFile: resolve(root, 'src/renderer/vite.config.ts'),
  logLevel: 'info',
});
