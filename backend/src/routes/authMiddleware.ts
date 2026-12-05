import type { FastifyReply, FastifyRequest } from 'fastify';
import type { BackendConfig } from '../config.js';
import type { DataStore } from '../db/store.js';
import { verifySessionToken } from '../services/crypto.js';

export interface AuthenticatedContext {
  userId: string;
  sessionId: string;
  deviceId: string;
}

declare module 'fastify' {
  interface FastifyRequest {
    auth?: AuthenticatedContext;
  }
}

export function createAuthGuard(config: BackendConfig, store: DataStore) {
  return async function requireAuth(request: FastifyRequest, reply: FastifyReply) {
    const authHeader = request.headers.authorization;
    if (!authHeader || !authHeader.startsWith('Bearer ')) {
      return reply.code(401).send({ error: 'Missing or invalid authorization header.' });
    }

    const token = authHeader.slice('Bearer '.length).trim();
    const payload = await verifySessionToken(token, config.jwtSigningSecret);
    if (!payload) {
      return reply.code(401).send({ error: 'Invalid or expired session token.' });
    }

    const session = await store.getSessionById(payload.sid);
    if (!session || session.revokedAt || new Date(session.expiresAt).getTime() <= Date.now()) {
      return reply.code(401).send({ error: 'Session revoked or expired.' });
    }

    const device = await store.getDeviceById(payload.did);
    if (!device || device.revokedAt || device.userId !== payload.sub) {
      return reply.code(401).send({ error: 'Device binding revoked or invalid.' });
    }

    const lockout = await store.getLockout(payload.sub);
    if (lockout.lockedUntil && new Date(lockout.lockedUntil).getTime() > Date.now()) {
      return reply.code(423).send({
        error: 'Account is temporarily locked due to repeated verification failures.',
        lockedUntil: lockout.lockedUntil,
      });
    }

    request.auth = {
      userId: payload.sub,
      sessionId: payload.sid,
      deviceId: payload.did,
    };
  };
}
