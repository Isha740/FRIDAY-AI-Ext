import type { FastifyInstance } from 'fastify';
import type { DataStore } from '../db/store.js';

export function registerHealthRoutes(app: FastifyInstance, deps: { store: DataStore }) {
  app.get('/health', async (_request, reply) => {
    return reply.send({ ok: true, service: 'friday-backend', timestamp: new Date().toISOString() });
  });

  app.get('/health/ready', async (_request, reply) => {
    try {
      const dbOk = await deps.store.ping();
      return reply.send({ ok: dbOk, db: dbOk ? 'up' : 'down' });
    } catch (err) {
      return reply.code(503).send({
        ok: false,
        db: 'down',
        error: err instanceof Error ? err.message : String(err),
      });
    }
  });
}
