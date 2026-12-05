import type { FastifyInstance } from 'fastify';
import type { BackendConfig } from '../config.js';
import type { DataStore } from '../db/store.js';
import { AuditService } from '../services/audit.js';
import { createAuthGuard } from './authMiddleware.js';

export function registerAuditRoutes(
  app: FastifyInstance,
  deps: { config: BackendConfig; store: DataStore; audit: AuditService }
) {
  const requireAuth = createAuthGuard(deps.config, deps.store);

  app.get('/api/audit', { preHandler: requireAuth }, async (request, reply) => {
    const entries = await deps.audit.list(request.auth!.userId);
    return reply.send({ entries });
  });

  app.get('/api/audit/verify', { preHandler: requireAuth }, async (request, reply) => {
    const verification = await deps.audit.verify(request.auth!.userId);
    return reply.send(verification);
  });
}
