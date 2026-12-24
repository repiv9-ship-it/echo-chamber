// Runs the API server and the Vite dev server together (cross-platform; `&` does not work in cmd.exe).
import { spawn, spawnSync } from 'node:child_process';

const win = process.platform === 'win32';
const procs = ['apps/server', 'apps/web'].map(ws =>
  spawn(win ? 'npm.cmd' : 'npm', ['run', 'dev', '--workspace', ws], { stdio: 'inherit', shell: win }));
let stopping = false;
const stop = (code = 0) => {
  if (stopping) return;
  stopping = true;
  for (const p of procs) {
    if (p.exitCode !== null || !p.pid) continue;
    // On Windows, killing the shell leaves node children running: kill the whole tree.
    if (win) spawnSync('taskkill', ['/pid', String(p.pid), '/T', '/F'], { stdio: 'ignore' });
    else p.kill('SIGTERM');
  }
  process.exit(code);
};
process.on('SIGINT', () => stop());
process.on('SIGTERM', () => stop());
for (const p of procs) p.on('exit', code => { if (code && !stopping) { console.error(`[dev] a process exited with code ${code}; stopping the others`); stop(code); } });
