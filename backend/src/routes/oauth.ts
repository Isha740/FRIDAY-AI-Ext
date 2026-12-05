import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { BackendConfig } from '../config.js';
import type { DataStore } from '../db/store.js';
import { OAuthBrokerService } from '../services/oauth.js';
import { createAuthGuard } from './authMiddleware.js';

export function registerOAuthRoutes(
  app: FastifyInstance,
  deps: {
    config: BackendConfig;
    store: DataStore;
    oauth: OAuthBrokerService;
  }
) {
  const { config, store, oauth } = deps;
  const requireAuth = createAuthGuard(config, store);

  app.post('/api/oauth/:provider/start', { preHandler: requireAuth }, async (request, reply) => {
    const { provider } = request.params as { provider: string };
    if (provider !== 'google' && provider !== 'microsoft') {
      return reply.code(400).send({ error: 'Supported providers: google, microsoft.' });
    }

    const body = z
      .object({
        scopes: z.array(z.string().min(1)).min(1),
      })
      .safeParse(request.body);
    if (!body.success) return reply.code(400).send({ error: body.error.message });

    const result = oauth.startPkceFlow({
      userId: request.auth!.userId,
      provider,
      scopes: body.data.scopes,
    });
    return reply.send(result);
  });

  app.get('/api/oauth/:provider/callback', async (request, reply) => {
    const { provider } = request.params as { provider: string };
    if (provider !== 'google' && provider !== 'microsoft') {
      return reply.code(400).send({ error: 'Unsupported provider.' });
    }
    const query = z
      .object({ code: z.string().min(1), state: z.string().min(1) })
      .safeParse(request.query);
    if (!query.success) return reply.code(400).send({ error: query.error.message });

    const outcome = await oauth.handleCallback({
      provider,
      code: query.data.code,
      state: query.data.state,
    });

    return reply.send({ connected: true, provider, ...outcome });
  });

  app.get('/api/oauth/connections', { preHandler: requireAuth }, async (request, reply) => {
    const conns = await store.listOAuthConnections(request.auth!.userId);
    // Never return encryptedRefreshToken to extension
    return reply.send({
      connections: conns.map((c) => ({
        provider: c.provider,
        scopes: c.scopes,
        status: c.status,
      })),
    });
  });

  app.delete('/api/oauth/:provider', { preHandler: requireAuth }, async (request, reply) => {
    const { provider } = request.params as { provider: string };
    if (provider !== 'google' && provider !== 'microsoft') {
      return reply.code(400).send({ error: 'Unsupported provider.' });
    }
    await oauth.revokeProvider(request.auth!.userId, provider);
    return reply.send({ revoked: true, provider });
  });
}
