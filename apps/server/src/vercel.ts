/** Runs the API on Vercel: every request comes in here. Bundled by tools/build-vercel.mjs. */
import type { IncomingMessage, ServerResponse } from 'node:http';
import { createServer } from './app.ts';

let ready: ReturnType<typeof createServer> | null = null;

export default async function handler(req: IncomingMessage, res: ServerResponse) {
  try {
    ready ??= createServer().then(async s => { await s.app.ready(); return s; });
    const { app } = await ready;
    app.routing(req, res);
  } catch (err) {
    ready = null; // for example a missing setting: say so and try again on the next request
    console.error(err);
    const setting = err instanceof Error && /environment variables|DEVICE_SIGNING_KEY|SERVICE_ROLE_KEY/.test(err.message);
    res.statusCode = 500;
    res.setHeader('Content-Type', 'application/json');
    res.end(JSON.stringify({ error: setting ? 'The server is missing settings. Add them in Vercel → Settings → Environment Variables.' : 'The server could not start.', code: 'server_error' }));
  }
  if (!res.writableFinished && !res.destroyed) await new Promise(done => { res.once('close', done); });
}
