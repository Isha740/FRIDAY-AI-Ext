import { randomUUID } from 'node:crypto';
import {
  generateAuthenticationOptions,
  generateRegistrationOptions,
  verifyAuthenticationResponse,
  verifyRegistrationResponse,
} from '@simplewebauthn/server';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { generateRecoveryCodes } from '@friday/shared';
import type { BackendConfig } from '../config.js';
import type { DataStore } from '../db/store.js';
import { AuditService } from '../services/audit.js';
import { hashRecoveryCode, signSessionToken } from '../services/crypto.js';
import { RealtimeEventBus } from '../services/events.js';
import { TaskRunnerService } from '../services/taskRunner.js';
import { createAuthGuard } from './authMiddleware.js';

const OnboardSchema = z.object({
  username: z.string().min(2).max(64),
  deviceName: z.string().min(1).max(120).default('Primary Browser'),
  devicePublicKey: z.string().min(8),
});

const ChallengeStore = new Map<string, { challenge: string; userId: string; deviceId?: string }>();

export function registerAuthRoutes(
  app: FastifyInstance,
  deps: {
    config: BackendConfig;
    store: DataStore;
    audit: AuditService;
    events: RealtimeEventBus;
    taskRunner: TaskRunnerService;
  }
) {
  const { config, store, audit, events, taskRunner } = deps;
  const requireAuth = createAuthGuard(config, store);

  // F1 Onboarding: create user, bind browser device, issue one-time recovery codes
  app.post('/api/auth/onboard', async (request, reply) => {
    const parsed = OnboardSchema.safeParse(request.body);
    if (!parsed.success) {
      return reply.code(400).send({ error: parsed.error.message });
    }

    const existing = await store.getUserByUsername(parsed.data.username);
    if (existing) {
      return reply.code(409).send({ error: 'Username already registered.' });
    }

    const userId = randomUUID();
    const deviceId = randomUUID();
    const now = new Date().toISOString();

    await store.createUser({ id: userId, username: parsed.data.username, createdAt: now });
    await store.createDevice({
      id: deviceId,
      userId,
      type: 'browser',
      name: parsed.data.deviceName,
      publicKey: parsed.data.devicePublicKey,
      boundAt: now,
      revokedAt: null,
    });

    const plainCodes = generateRecoveryCodes(8);
    await store.saveRecoveryCodes(
      plainCodes.map((c) => ({
        id: randomUUID(),
        userId,
        codeHash: hashRecoveryCode(c),
        usedAt: null,
      }))
    );

    // Issue initial onboarding session so user can immediately register WebAuthn passkey & pair phone
    const sessionId = randomUUID();
    const expiresAt = new Date(Date.now() + config.sessionTtlMinutes * 60_000).toISOString();
    await store.createSession({
      id: sessionId,
      userId,
      deviceId,
      issuedAt: now,
      expiresAt,
      revokedAt: null,
    });
    const sessionToken = await signSessionToken(
      { sid: sessionId, sub: userId, did: deviceId },
      config.jwtSigningSecret,
      config.sessionTtlMinutes
    );

    await audit.record(userId, 'user_onboarded', {
      username: parsed.data.username,
      deviceId,
    });

    return reply.code(201).send({
      userId,
      deviceId,
      username: parsed.data.username,
      sessionId,
      sessionToken,
      expiresAt,
      recoveryCodes: plainCodes,
    });
  });

  // WebAuthn Passkey Registration Options
  app.post('/api/auth/passkey/register/options', async (request, reply) => {
    const body = z
      .object({ userId: z.string().uuid(), deviceId: z.string().uuid() })
      .safeParse(request.body);
    if (!body.success) return reply.code(400).send({ error: body.error.message });

    const user = await store.getUserById(body.data.userId);
    if (!user) return reply.code(404).send({ error: 'User not found.' });

    const existingCreds = await store.listWebAuthnCredentials(user.id);
    const options = await generateRegistrationOptions({
      rpName: config.rpName,
      rpID: config.rpId,
      userName: user.username,
      userID: Buffer.from(user.id),
      attestationType: 'none',
      excludeCredentials: existingCreds.map((c) => ({ id: c.credentialId })),
      authenticatorSelection: {
        residentKey: 'preferred',
        userVerification: 'required',
      },
    });

    ChallengeStore.set(`reg:${user.id}`, {
      challenge: options.challenge,
      userId: user.id,
      deviceId: body.data.deviceId,
    });

    return reply.send(options);
  });

  // WebAuthn Passkey Registration Verification
  app.post('/api/auth/passkey/register/verify', async (request, reply) => {
    const body = z
      .object({
        userId: z.string().uuid(),
        deviceId: z.string().uuid(),
        response: z.any(),
      })
      .safeParse(request.body);
    if (!body.success) return reply.code(400).send({ error: body.error.message });

    const pending = ChallengeStore.get(`reg:${body.data.userId}`);
    if (!pending) return reply.code(400).send({ error: 'No pending passkey registration challenge.' });

    const verification = await verifyRegistrationResponse({
      response: body.data.response,
      expectedChallenge: pending.challenge,
      expectedOrigin: config.expectedOrigins,
      expectedRPID: config.rpId,
    });

    if (!verification.verified || !verification.registrationInfo) {
      return reply.code(400).send({ error: 'Passkey registration failed verification.' });
    }

    const { credential } = verification.registrationInfo;
    await store.saveWebAuthnCredential({
      id: randomUUID(),
      userId: body.data.userId,
      deviceId: body.data.deviceId,
      credentialId: credential.id,
      publicKey: Buffer.from(credential.publicKey).toString('base64url'),
      signCount: credential.counter,
      transports: (credential.transports ?? []) as string[],
    });

    ChallengeStore.delete(`reg:${body.data.userId}`);
    await audit.record(body.data.userId, 'passkey_registered', { deviceId: body.data.deviceId });
    return reply.send({ verified: true, credentialId: credential.id });
  });

  // WebAuthn Passkey Login Options
  app.post('/api/auth/passkey/login/options', async (request, reply) => {
    const body = z.object({ username: z.string().min(1) }).safeParse(request.body);
    if (!body.success) return reply.code(400).send({ error: body.error.message });

    const user = await store.getUserByUsername(body.data.username);
    if (!user) return reply.code(404).send({ error: 'User not found.' });

    const creds = await store.listWebAuthnCredentials(user.id);
    const options = await generateAuthenticationOptions({
      rpID: config.rpId,
      userVerification: 'required',
      allowCredentials: creds.map((c) => ({ id: c.credentialId })),
    });

    ChallengeStore.set(`auth:${user.id}`, { challenge: options.challenge, userId: user.id });
    return reply.send({ userId: user.id, options });
  });

  // WebAuthn Passkey Login Verification -> returns short-lived device-bound session JWT
  app.post('/api/auth/passkey/login/verify', async (request, reply) => {
    const body = z
      .object({
        userId: z.string().uuid(),
        deviceId: z.string().uuid(),
        response: z.any(),
      })
      .safeParse(request.body);
    if (!body.success) return reply.code(400).send({ error: body.error.message });

    const device = await store.getDeviceById(body.data.deviceId);
    if (!device || device.revokedAt || device.userId !== body.data.userId) {
      return reply.code(403).send({ error: 'Device not bound or revoked.' });
    }

    const lockout = await store.getLockout(body.data.userId);
    if (lockout.lockedUntil && new Date(lockout.lockedUntil).getTime() > Date.now()) {
      return reply.code(423).send({
        error: 'Account locked due to repeated failures.',
        lockedUntil: lockout.lockedUntil,
      });
    }

    const pending = ChallengeStore.get(`auth:${body.data.userId}`);
    if (!pending) return reply.code(400).send({ error: 'Missing authentication challenge.' });

    const credId = String(body.data.response?.id ?? '');
    const storedCred = await store.getWebAuthnCredentialById(credId);
    if (!storedCred || storedCred.userId !== body.data.userId) {
      return reply.code(403).send({ error: 'Unknown WebAuthn credential.' });
    }

    const verification = await verifyAuthenticationResponse({
      response: body.data.response,
      expectedChallenge: pending.challenge,
      expectedOrigin: config.expectedOrigins,
      expectedRPID: config.rpId,
      credential: {
        id: storedCred.credentialId,
        publicKey: Buffer.from(storedCred.publicKey, 'base64url'),
        counter: storedCred.signCount,
      },
    });

    if (!verification.verified) {
      return reply.code(401).send({ error: 'Passkey verification failed.' });
    }

    await store.updateWebAuthnSignCount(
      storedCred.credentialId,
      verification.authenticationInfo.newCounter
    );
    ChallengeStore.delete(`auth:${body.data.userId}`);

    const sessionId = randomUUID();
    const now = new Date();
    const expiresAt = new Date(now.getTime() + config.sessionTtlMinutes * 60_000).toISOString();
    await store.createSession({
      id: sessionId,
      userId: body.data.userId,
      deviceId: body.data.deviceId,
      issuedAt: now.toISOString(),
      expiresAt,
      revokedAt: null,
    });

    const sessionToken = await signSessionToken(
      { sid: sessionId, sub: body.data.userId, did: body.data.deviceId },
      config.jwtSigningSecret,
      config.sessionTtlMinutes
    );

    await audit.record(body.data.userId, 'session_unlocked', {
      sessionId,
      deviceId: body.data.deviceId,
    });

    return reply.send({ sessionId, sessionToken, expiresAt });
  });

  // Single-use recovery code unlock (Section 8.11)
  app.post('/api/auth/recovery', async (request, reply) => {
    const body = z
      .object({
        username: z.string().min(1),
        deviceId: z.string().uuid(),
        recoveryCode: z.string().min(5),
      })
      .safeParse(request.body);
    if (!body.success) return reply.code(400).send({ error: body.error.message });

    const user = await store.getUserByUsername(body.data.username);
    if (!user) return reply.code(404).send({ error: 'User not found.' });

    const device = await store.getDeviceById(body.data.deviceId);
    if (!device || device.revokedAt || device.userId !== user.id) {
      return reply.code(403).send({ error: 'Device not bound or revoked.' });
    }

    const ok = await store.consumeRecoveryCode(user.id, hashRecoveryCode(body.data.recoveryCode));
    if (!ok) {
      await audit.record(user.id, 'recovery_code_failed', { deviceId: body.data.deviceId });
      return reply.code(401).send({ error: 'Invalid or already used recovery code.' });
    }

    // Clear lockout on valid single-use recovery code
    await store.setLockout({ userId: user.id, failedCount: 0, lockedUntil: null });

    const sessionId = randomUUID();
    const now = new Date();
    const expiresAt = new Date(now.getTime() + config.sessionTtlMinutes * 60_000).toISOString();
    await store.createSession({
      id: sessionId,
      userId: user.id,
      deviceId: body.data.deviceId,
      issuedAt: now.toISOString(),
      expiresAt,
      revokedAt: null,
    });

    const sessionToken = await signSessionToken(
      { sid: sessionId, sub: user.id, did: body.data.deviceId },
      config.jwtSigningSecret,
      config.sessionTtlMinutes
    );

    await audit.record(user.id, 'recovery_code_used', { sessionId, deviceId: body.data.deviceId });
    return reply.send({ sessionId, sessionToken, expiresAt });
  });

  // Lock active session immediately ("Friday, lock")
  app.post('/api/auth/lock', { preHandler: requireAuth }, async (request, reply) => {
    const { userId, sessionId } = request.auth!;
    taskRunner.abortAllForSession(sessionId);
    await store.revokeSession(sessionId);
    await audit.record(userId, 'session_locked', { sessionId });
    return reply.send({ locked: true });
  });

  // Global Kill Switch (Section 8.10): revokes ALL sessions, OAuth tokens, and device bindings
  app.post('/api/auth/kill-switch', { preHandler: requireAuth }, async (request, reply) => {
    const { userId, sessionId } = request.auth!;
    taskRunner.abortAllForSession(sessionId);
    await store.revokeAllUserSessions(userId);
    await store.revokeAllOAuthConnections(userId);
    await store.revokeAllUserDevices(userId);

    await audit.record(userId, 'kill_switch_activated', { triggeredBySession: sessionId });
    events.publish({
      type: 'kill_switch',
      userId,
      payload: { triggeredAt: new Date().toISOString() },
    });

    return reply.send({
      killSwitchActivated: true,
      message: 'All sessions, OAuth connections, and device bindings have been revoked.',
    });
  });
}
