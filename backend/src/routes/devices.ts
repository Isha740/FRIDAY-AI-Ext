import { randomBytes, randomUUID } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import QRCode from 'qrcode';
import { z } from 'zod';
import type { BackendConfig } from '../config.js';
import type { DataStore } from '../db/store.js';
import { AuditService } from '../services/audit.js';
import { signSessionToken } from '../services/crypto.js';
import { createAuthGuard } from './authMiddleware.js';

const pendingPairings = new Map<
  string,
  { userId: string; pairingToken: string; expiresAt: number }
>();

export function registerDeviceRoutes(
  app: FastifyInstance,
  deps: { config: BackendConfig; store: DataStore; audit: AuditService }
) {
  const { config, store, audit } = deps;
  const requireAuth = createAuthGuard(config, store);

  // Generate QR code payload to pair phone approval PWA
  app.post('/api/devices/pair/init', { preHandler: requireAuth }, async (request, reply) => {
    const { userId } = request.auth!;
    const pairingToken = randomBytes(24).toString('base64url');
    const expiresAt = Date.now() + 5 * 60_000;
    pendingPairings.set(pairingToken, { userId, pairingToken, expiresAt });

    const pairingUrl = new URL(config.phoneAppOrigin);
    pairingUrl.searchParams.set('pairToken', pairingToken);
    pairingUrl.searchParams.set('backend', config.publicBaseUrl);

    const qrDataUrl = await QRCode.toDataURL(pairingUrl.toString());
    await audit.record(userId, 'phone_pairing_initiated', {});
    return reply.send({
      pairingToken,
      pairingUrl: pairingUrl.toString(),
      qrDataUrl,
      expiresAt: new Date(expiresAt).toISOString(),
    });
  });

  // Phone PWA completes pairing -> creates phone device + phone session JWT
  app.post('/api/devices/pair/complete', async (request, reply) => {
    const body = z
      .object({
        pairingToken: z.string().min(10),
        deviceName: z.string().min(1).max(120).default('Paired Phone PWA'),
        publicKey: z.string().min(8),
      })
      .safeParse(request.body);
    if (!body.success) return reply.code(400).send({ error: body.error.message });

    const pending = pendingPairings.get(body.data.pairingToken);
    if (!pending || pending.expiresAt < Date.now()) {
      return reply.code(400).send({ error: 'Invalid or expired pairing token.' });
    }
    pendingPairings.delete(body.data.pairingToken);

    const deviceId = randomUUID();
    const now = new Date().toISOString();
    await store.createDevice({
      id: deviceId,
      userId: pending.userId,
      type: 'phone',
      name: body.data.deviceName,
      publicKey: body.data.publicKey,
      boundAt: now,
      revokedAt: null,
    });

    const sessionId = randomUUID();
    const expiresAt = new Date(Date.now() + 7 * 24 * 60 * 60_000).toISOString();
    await store.createSession({
      id: sessionId,
      userId: pending.userId,
      deviceId,
      issuedAt: now,
      expiresAt,
      revokedAt: null,
    });

    const phoneSessionToken = await signSessionToken(
      { sid: sessionId, sub: pending.userId, did: deviceId },
      config.jwtSigningSecret,
      7 * 24 * 60
    );

    await audit.record(pending.userId, 'phone_paired', {
      deviceId,
      deviceName: body.data.deviceName,
    });

    return reply.code(201).send({
      userId: pending.userId,
      deviceId,
      sessionToken: phoneSessionToken,
      expiresAt,
    });
  });

  app.get('/api/devices', { preHandler: requireAuth }, async (request, reply) => {
    const devices = await store.listDevices(request.auth!.userId);
    return reply.send({ devices });
  });

  app.delete('/api/devices/:deviceId', { preHandler: requireAuth }, async (request, reply) => {
    const { deviceId } = request.params as { deviceId: string };
    await store.revokeDevice(request.auth!.userId, deviceId);
    await audit.record(request.auth!.userId, 'device_revoked', { deviceId });
    return reply.send({ revoked: true, deviceId });
  });
}
