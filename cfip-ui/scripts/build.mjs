import { build } from 'esbuild';
import { cp, mkdir, rm } from 'node:fs/promises';

await rm('dist', { recursive: true, force: true });
await mkdir('dist/vendor', { recursive: true });
await build({ entryPoints: ['src/cfip.js'], outfile: 'dist/cfip.js',
  minify: true, target: ['es2020'], format: 'iife', legalComments: 'none' });
await build({ entryPoints: ['src/cfip.css'], outfile: 'dist/cfip.css', minify: true });
await build({ entryPoints: ['src/app.js'], outfile: 'dist/app.js',
  minify: true, target: ['es2020'], format: 'iife', legalComments: 'none' });
await build({ entryPoints: ['src/app.css'], outfile: 'dist/app.css', minify: true });
await cp('node_modules/papaparse/papaparse.min.js', 'dist/vendor/papaparse.min.js');
console.log('dist ready');
