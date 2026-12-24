/**
 * Builds everything for Netlify: the web app (apps/web/dist) and the API as one file, where Netlify looks for a server.
 * One file, because Netlify's packer confuses two files called index.ts in different packages.
 * Usage: npm run build:online
 */
import { build } from 'esbuild';
import { execSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));
execSync('npm run build', { cwd: root, stdio: 'inherit' });
await build({
  absWorkingDir: root, entryPoints: ['apps/server/src/online.ts'], outfile: 'apps/server/netlify/server/index.mjs',
  bundle: true, platform: 'node', target: 'node24', format: 'esm', external: ['bufferutil', 'utf-8-validate'], logLevel: 'warning' // require, __filename and __dirname are added by Netlify's packer
});
