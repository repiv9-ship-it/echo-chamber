import { existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

/** The project folder. Searched for, because online the server is packed into another folder than apps/server/src. */
export const ROOT = (() => {
  const start = dirname(fileURLToPath(import.meta.url));
  for (let dir = start; ; dir = dirname(dir)) {
    if (existsSync(join(dir, 'firmware', 'echo-universal'))) return dir;
    if (dir === dirname(dir)) return join(start, '../../..');
  }
})();
export const firmwareFile = (path: string) => join(ROOT, 'firmware', path);
