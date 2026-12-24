/**
 * Runs the API on Netlify Server (packed by tools/build-online.mjs). Netlify starts it when a request comes in and stops it a few minutes after the last one,
 * so it listens to the devices only while somebody has the app open: see routes/live.ts.
 */
process.env.ON_DEMAND = 'true'; // read when the server is loaded, so before the import below
const { createServer } = await import('./app.ts');

const { app, log, host } = await createServer();
await app.listen({ port: Number(process.env.PORT) || 8787 });

process.on('SIGTERM', () => {
  log.info('replaced by a new server');
  void host.close().catch(err => log.error({ err }, 'could not hand over')).finally(() => app.close());
});

export {}; // makes this file a module, which "await" above needs
