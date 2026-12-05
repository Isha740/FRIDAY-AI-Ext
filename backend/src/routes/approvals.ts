import { randomUUID } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import {
  buildConfirmationSummary,
  generateChallengePhrase,
  validateAction,
} from '@friday/shared';
import type { BackendConfig } from '../config.js';
import type { DataStore } from '../db/store.js';
import { AuditService } from '../services/audit.js';
import { RealtimeEventBus } from '../services/events.js';
import { createAuthGuard } from './authMiddleware.js';

export function registerApprovalRoutes(
  app: FastifyInstance,
  deps: {
    config: BackendConfig;
    store: DataStore;
    audit: AuditService;
    events: RealtimeEventBus;
  }
) {
  const { config, store, audit, events } = deps;
  const requireAuth = createAuthGuard(config, store);

  // Extension requests separate-device phone approval for High / Critical actions
  app.post('/api/approvals/request', { preHandler: requireAuth }, async (request, reply) => {
    const body = z
      .object({
        action: z.object({
          id: z.string().uuid(),
          type: z.string().min(1),
          params: z.record(z.string(), z.unknown()).default({}),
        }),
      })
      .safeParse(request.body);
    if (!body.success) return reply.code(400).send({ error: body.error.message });

    const validated = validateAction(body.data.action);
    if (!validated.ok) return reply.code(400).send({ error: validated.error });

    const { userId, sessionId } = request.auth!;
    const action = validated.action;

    // Ensure a pending task record exists to satisfy FK constraints in Postgres
    const existingTask = await store.getTaskById(action.id);
    if (!existingTask) {
      await store.createTask({
        id: action.id,
        userId,
        sessionId,
        actionType: action.type,
        params: action.params,
        riskTier: action.riskTier,
        status: 'pending',
        createdAt: new Date().toISOString(),
        finishedAt: null,
      });
    }

    const approvalId = randomUUID();
    const challenge = generateChallengePhrase(3);
    const requestedAt = new Date().toISOString();

    await store.createApproval({
      id: approvalId,
      taskId: action.id,
      deviceId: null,
      requestedAt,
      decidedAt: null,
      decision: null,
      challenge,
    });

    const confirmation = buildConfirmationSummary(action);
    events.publish({
      type: 'approval_requested',
      userId,
      payload: {
        approvalId,
        taskId: action.id,
        challenge,
        confirmation,
        requestedAt,
      },
    });

    await audit.record(userId, 'phone_approval_requested', {
      approvalId,
      taskId: action.id,
      actionType: action.type,
      riskTier: action.riskTier,
    });

    return reply.code(201).send({
      approvalId,
      taskId: action.id,
      challenge,
      confirmation,
      requestedAt,
    });
  });

  // Phone PWA polls pending approvals (with full structured action details)
  app.get('/api/approvals/pending', { preHandler: requireAuth }, async (request, reply) => {
    const { userId } = request.auth!;
    const pending = await store.listPendingApprovals(userId);
    const enriched = await Promise.all(
      pending.map(async (appRow) => {
        const task = await store.getTaskById(appRow.taskId);
        const confirmation = task
          ? buildConfirmationSummary({
              id: task.id,
              type: task.actionType,
              params: task.params,
              riskTier: task.riskTier,
              reversible: true,
            })
          : null;
        return { ...appRow, confirmation };
      })
    );
    return reply.send({ approvals: enriched });
  });

  app.get('/api/approvals/:approvalId', { preHandler: requireAuth }, async (request, reply) => {
    const { approvalId } = request.params as { approvalId: string };
    const approval = await store.getApprovalById(approvalId);
    if (!approval) return reply.code(404).send({ error: 'Approval not found.' });
    return reply.send({ approval });
  });

  // Phone PWA submits approve / deny decision
  app.post('/api/approvals/:approvalId/decide', { preHandler: requireAuth }, async (request, reply) => {
    const { approvalId } = request.params as { approvalId: string };
    const body = z
      .object({
        decision: z.enum(['approved', 'denied']),
        biometricVerified: z.boolean().default(true),
      })
      .safeParse(request.body);
    if (!body.success) return reply.code(400).send({ error: body.error.message });

    const { userId, deviceId } = request.auth!;
    const device = await store.getDeviceById(deviceId);
    if (!device || device.type !== 'phone' || device.revokedAt) {
      return reply.code(403).send({ error: 'Only a paired, active phone device can decide approvals.' });
    }

    if (!body.data.biometricVerified) {
      return reply.code(403).send({ error: 'Phone passkey/biometric verification is required.' });
    }

    const approval = await store.getApprovalById(approvalId);
    if (!approval || approval.decision !== null) {
      return reply.code(404).send({ error: 'Pending approval not found or already decided.' });
    }

    await store.decideApproval(approvalId, deviceId, body.data.decision);
    await audit.record(userId, 'phone_approval_decided', {
      approvalId,
      taskId: approval.taskId,
      decision: body.data.decision,
      phoneDeviceId: deviceId,
    });

    events.publish({
      type: 'approval_decided',
      userId,
      payload: {
        approvalId,
        taskId: approval.taskId,
        decision: body.data.decision,
      },
    });

    return reply.send({ approvalId, decision: body.data.decision });
  });

  // Server-Sent Events stream for real-time phone notifications & extension progress
  app.get('/api/events/stream', { preHandler: requireAuth }, async (request, reply) => {
    const { userId } = request.auth!;
    reply.raw.writeHead(200, {
      'Content-Type': 'text/event-stream',
      'Cache-Control': 'no-cache',
      Connection: 'keep-alive',
    });

    reply.raw.write(`event: connected\ndata: ${JSON.stringify({ userId })}\n\n`);
    const unsubscribe = events.subscribe(userId, (evt) => {
      reply.raw.write(`event: ${evt.type}\ndata: ${JSON.stringify(evt)}\n\n`);
    });

    request.raw.on('close', () => {
      unsubscribe();
    });
  });
}
