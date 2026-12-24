import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { HttpError, requireOwned, requireUser } from '../auth.ts';
import { visionConfigured } from '../ai/groq.ts';
import { checkImage, scanPhoto } from '../ai/photo.ts';

/** Guided photo session: one photo in, the things seen in it out. Nothing is stored; the web app builds an unsaved draft from the answers. */
export function photoRoutes(app: FastifyInstance) {
  app.post('/api/rooms/:id/photo-scan', { bodyLimit: 4 * 1024 * 1024, config: { rateLimit: { max: 30, timeWindow: '1 minute' } } }, async req => {
    const user = await requireUser(req);
    await requireOwned<{ org_id: string }>(user.id, 'rooms', (req.params as { id: string }).id, 'id, org_id', true);
    if (!visionConfigured()) throw new HttpError(503, 'AI is not configured: set GROQ_API_KEY in the server .env.', 'ai_unconfigured');
    const body = z.object({ image: z.string().min(100).max(3_900_000) }).parse(req.body);
    return scanPhoto(checkImage(body.image));
  });
}
