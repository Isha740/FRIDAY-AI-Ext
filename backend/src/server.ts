import { buildApp } from './app.js';

async function main() {
  const { app, deps } = await buildApp();
  try {
    await app.listen({ port: deps.config.port, host: deps.config.host });
    app.log.info(`Friday AI Backend listening on http://${deps.config.host}:${deps.config.port}`);
  } catch (err) {
    app.log.error(err);
    process.exit(1);
  }
}

main();
