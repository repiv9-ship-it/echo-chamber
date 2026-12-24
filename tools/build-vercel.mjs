/**
 * Builds the project for Vercel (Build Output API, .vercel/output): the web app as static files and the API as one function.
 * Usage: npm run build:vercel
 */
import { build } from 'esbuild';
import { cp, mkdir, rm, writeFile } from 'node:fs/promises';
import { execSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url)), out = `${root}/.vercel/output`, fn = `${out}/functions/api.func`;
await rm(out, { recursive: true, force: true });
execSync('npm run build', { cwd: root, stdio: 'inherit' });
await mkdir(fn, { recursive: true });
await cp(`${root}/apps/web/dist`, `${out}/static`, { recursive: true });

// Same depth as the source, so the paths to firmware/ written in the routes stay right.
const entry = 'apps/server/src/routes/_vercel.mjs';
await build({
  entryPoints: [`${root}/apps/server/src/vercel.ts`], outfile: `${fn}/${entry}`, absWorkingDir: root,
  bundle: true, platform: 'node', target: 'node22', format: 'esm', external: ['bufferutil', 'utf-8-validate'], logLevel: 'warning',
  banner: { js: "import{createRequire as _cr}from'node:module';import{fileURLToPath as _fp}from'node:url';import{dirname as _dn}from'node:path';const require=_cr(import.meta.url),__filename=_fp(import.meta.url),__dirname=_dn(__filename);" }
});
await cp(`${root}/firmware`, `${fn}/firmware`, { recursive: true, filter: s => !s.endsWith('echo_config.h') });
await writeFile(`${fn}/package.json`, '{"type":"module"}');
await writeFile(`${fn}/.vc-config.json`, JSON.stringify({
  runtime: 'nodejs22.x', handler: entry, launcherType: 'Nodejs', shouldAddHelpers: false, supportsResponseStreaming: true, supportsCancellation: true, maxDuration: 300
}, null, 2));
const safe = { 'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'strict-origin-when-cross-origin', 'X-Frame-Options': 'DENY' };
await writeFile(`${out}/config.json`, JSON.stringify({ version: 3, routes: [
  { src: '/(.*)', headers: safe, continue: true },
  { src: '/assets/(.*)', headers: { 'Cache-Control': 'public, max-age=31536000, immutable' }, continue: true },
  { handle: 'filesystem' },
  { src: '/api/(.*)', dest: '/api' },
  { src: '/(.*)', dest: '/index.html' }
] }, null, 2));
console.log('Vercel output ready in .vercel/output');
