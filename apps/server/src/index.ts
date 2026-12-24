/** Runs the API as a normal, permanent server (your computer or any machine that stays on). */
import { createServer } from './app.ts';
import { config } from './config.ts';
import { db } from './db.ts';

const { app, log, host } = await createServer();
{
  // Fail fast with an actionable message if the database schema is not installed or the key is wrong.
  const { error } = await db().from('incidents').select('id').limit(1);
  if (error) {
    const hint = error.code === 'PGRST205' || error.code === '42P01'
      ? 'The Echo Chamber tables do not exist yet. Open Supabase → SQL Editor, paste supabase/setup.sql and run it, then restart the server.'
      : /invalid api key|jwt/i.test(error.message) ? 'SUPABASE_SERVICE_ROLE_KEY is not a valid secret key for this project.' : `Database check failed: ${error.message}`;
    log.error(hint);
    console.error(`\n[echo] ${hint}\n`);
    process.exit(1);
  }
}
await host.open();
await app.listen({ port: config.apiPort, host: config.apiHost });

async function shutdown(signal: string) {
  log.info({ signal }, 'shutting down');
  await host.close().catch(() => {});
  await app.close();
  process.exit(0);
}
process.on('SIGINT', () => void shutdown('SIGINT'));
process.on('SIGTERM', () => void shutdown('SIGTERM'));
