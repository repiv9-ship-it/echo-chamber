/**
 * Online (Netlify) the server is stopped a few minutes after its last request. The web app keeps this request open, and as long as
 * at least one is open the server listens to the devices. A request ends after a few minutes; the app opens the next one
 * a little earlier, so listening goes on without a gap.
 */
import type { ServerResponse } from 'node:http';
import type { FastifyInstance } from 'fastify';
import { HttpError, requireUser } from '../auth.ts';
import { config } from '../config.ts';

export const LIVE_REQUEST_MS = 270_000;
const BEAT_MS = 5000, MAX_PER_USER = 6;

export interface LiveHost { open(): Promise<void>; close(): Promise<void>; state(): 'listening' | 'waiting' }

export function liveRoutes(app: FastifyInstance, host: LiveHost, onDemand = config.onDemand, lastMs = LIVE_REQUEST_MS) {
  const open = new Map<string, number>();
  let total = 0;
  const streams = new Set<ServerResponse>();
  app.addHook('preClose', async () => { for (const s of streams) s.end(); }); // the app asks the next server
  app.get('/api/live', async (req, reply) => {
    const user = await requireUser(req);
    if (!onDemand) return { always: true };
    const mine = open.get(user.id) ?? 0;
    if (mine >= MAX_PER_USER) throw new HttpError(429, 'Too many open windows');
    open.set(user.id, mine + 1);
    total++;
    reply.hijack();
    const res = reply.raw;
    streams.add(res);
    res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-store, no-transform', 'X-Content-Type-Options': 'nosniff' });
    const beat = () => { res.write(`data: ${host.state()}\n\n`); };
    const timer = setInterval(beat, BEAT_MS), end = setTimeout(() => res.end(), lastMs);
    const closed = new Promise<void>(done => res.once('close', done));
    if (total === 1) await host.open().catch(err => { req.log.error({ err }, 'could not start listening to devices'); res.end(); }); // the app asks again
    if (!res.writableEnded && !res.destroyed) beat();
    await closed;
    clearInterval(timer); clearTimeout(end); streams.delete(res);
    const left = (open.get(user.id) ?? 1) - 1;
    if (left) open.set(user.id, left); else open.delete(user.id);
    if (--total === 0) await host.close().catch(err => req.log.error({ err }, 'could not stop listening to devices'));
  });
}
