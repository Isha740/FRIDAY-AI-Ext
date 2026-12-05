import { randomUUID } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import {
  buildConfirmationSummary,
  checkActionPermissions,
  generateChallengePhrase,
  getRequiredChecks,
  validateAction,
  type PersonalityStyle,
} from '@friday/shared';
import type { BackendConfig } from '../config.js';
import type { DataStore } from '../db/store.js';
import { AIProviderService } from '../services/ai/provider.js';
import { AuditService } from '../services/audit.js';
import { RealtimeEventBus } from '../services/events.js';
import { TaskRunnerService } from '../services/taskRunner.js';
import { createAuthGuard } from './authMiddleware.js';

const ParseSchema = z.object({
  transcript: z.string().min(1).max(2000),
  pageContext: z
    .object({
      url: z.string().optional(),
      title: z.string().optional(),
      untrustedSnippet: z.string().optional(),
    })
    .optional(),
});

const ExecuteSchema = z.object({
  action: z.object({
    id: z.string().optional(),
    type: z.string().min(1),
    params: z.record(z.string(), z.unknown()).default({}),
  }),
  verification: z.object({
    voiceMatched: z.boolean(),
    antiSpoofPassed: z.boolean(),
    challengePassed: z.boolean(),
    fallbackPasskeyUsed: z.boolean().optional().default(false),
    spokenConfirmed: z.boolean(),
    screenTapped: z.boolean(),
    freshPasskeyTapped: z.boolean().optional().default(false),
    approvalId: z.string().uuid().optional(),
  }),
  persona: z
    .object({
      personality: z.enum(['playful', 'balanced', 'professional']).default('balanced'),
      shortReplyMode: z.boolean().default(false),
      repeatedRequest: z.boolean().default(false),
    })
    .optional(),
});

export function registerTaskRoutes(
  app: FastifyInstance,
  deps: {
    config: BackendConfig;
    store: DataStore;
    audit: AuditService;
    ai: AIProviderService;
    events: RealtimeEventBus;
    taskRunner: TaskRunnerService;
  }
) {
  const { config, store, audit, ai, events, taskRunner } = deps;
  const requireAuth = createAuthGuard(config, store);

  // Step F5: Parse speech/text command into structured Action + deterministic confirmation + fresh challenge
  app.post('/api/tasks/parse', { preHandler: requireAuth }, async (request, reply) => {
    const parsedBody = ParseSchema.safeParse(request.body);
    if (!parsedBody.success) {
      return reply.code(400).send({ error: parsedBody.error.message });
    }

    const { userId } = request.auth!;
    const { action, providerUsed } = await ai.parseIntent(
      parsedBody.data.transcript,
      parsedBody.data.pageContext
    );

    const confirmation = buildConfirmationSummary(action);
    const requirements = getRequiredChecks(action.riskTier);
    const permissions = await store.listPermissions(userId);
    const permissionCheck = checkActionPermissions(action, permissions);
    const challengePhrase = requirements.requiresChallengePhrase
      ? generateChallengePhrase(3)
      : null;

    await audit.record(userId, 'intent_parsed', {
      actionId: action.id,
      actionType: action.type,
      riskTier: action.riskTier,
      providerUsed,
      permissionAllowed: permissionCheck.allowed,
    });

    return reply.send({
      action,
      confirmation,
      requirements,
      permissionCheck,
      challengePhrase,
      providerUsed,
    });
  });

  // Steps F7-F10: Enforce all authorization checks in code, execute, report in persona
  app.post('/api/tasks/execute', { preHandler: requireAuth }, async (request, reply) => {
    const parsedBody = ExecuteSchema.safeParse(request.body);
    if (!parsedBody.success) {
      return reply.code(400).send({ error: parsedBody.error.message });
    }

    const { userId, sessionId } = request.auth!;
    const validated = validateAction(parsedBody.data.action);
    if (!validated.ok) {
      return reply.code(400).send({ error: validated.error });
    }

    const action = validated.action;
    const reqs = getRequiredChecks(action.riskTier);
    const v = parsedBody.data.verification;

    // 1. Voice + anti-spoof verification (or passkey fallback when sick/noisy)
    const voiceOk = (v.voiceMatched && v.antiSpoofPassed) || v.fallbackPasskeyUsed;
    if (!voiceOk) {
      await audit.record(userId, 'authorization_denied', {
        actionType: action.type,
        reason: 'voice_verification_failed',
      });
      return reply.code(403).send({ error: 'Voice verification and anti-spoofing check failed.' });
    }

    // 2. Challenge-response check for Medium+
    if (reqs.requiresChallengePhrase && !v.challengePassed && !v.fallbackPasskeyUsed) {
      await audit.record(userId, 'authorization_denied', {
        actionType: action.type,
        reason: 'challenge_phrase_failed',
      });
      return reply.code(403).send({ error: 'Challenge phrase verification required.' });
    }

    // 3. Spoken + on-screen confirmation check
    if (reqs.requiresSpokenAndScreenConfirm && (!v.spokenConfirmed || !v.screenTapped)) {
      return reply.code(403).send({
        error: `Risk tier '${action.riskTier}' requires both spoken and on-screen confirmation.`,
      });
    }

    // 4. Fresh passkey tap for Critical actions
    if (reqs.requiresFreshPasskeyTap && !v.freshPasskeyTapped) {
      return reply.code(403).send({
        error: 'Critical actions require a fresh passkey tap on this device.',
      });
    }

    // 5. Phone approval check for High & Critical actions
    if (reqs.requiresPhoneApproval) {
      if (!v.approvalId) {
        return reply.code(403).send({
          error: `Risk tier '${action.riskTier}' requires separate-device phone approval.`,
        });
      }
      const approval = await store.getApprovalById(v.approvalId);
      if (!approval || approval.taskId !== action.id || approval.decision !== 'approved') {
        await audit.record(userId, 'authorization_denied', {
          actionType: action.type,
          reason: 'phone_approval_missing_or_denied',
          approvalId: v.approvalId,
        });
        return reply.code(403).send({ error: 'Valid approved phone approval is required.' });
      }
    }

    // 6. Permission check (F8)
    const permissions = await store.listPermissions(userId);
    const perm = checkActionPermissions(action, permissions);
    if (!perm.allowed) {
      await audit.record(userId, 'permission_denied', {
        actionType: action.type,
        availableCapabilities: perm.availableCapabilities,
      });
      return reply.code(403).send({
        error: perm.explanation,
        permissionCheck: perm,
      });
    }

    // 7. Execute task with idempotency & retries
    const { taskId, result, steps } = await taskRunner.execute({
      userId,
      sessionId,
      action,
    });

    const user = await store.getUserById(userId);
    const personaCfg = parsedBody.data.persona;
    const personaReply = await ai.renderPersonaResponse(result, {
      username: user?.username ?? 'there',
      personality: (personaCfg?.personality ?? 'balanced') as PersonalityStyle,
      shortReplyMode: personaCfg?.shortReplyMode ?? false,
      repeatedRequest: personaCfg?.repeatedRequest ?? false,
    });

    return reply.send({
      taskId,
      result,
      steps,
      spokenReply: personaReply.text,
      usedFallbackPersona: personaReply.usedFallback,
    });
  });

  // Record voice mismatch failure; after 3 failures lock for cooldown and alert phone (Section 5.4)
  app.post('/api/tasks/voice-failure', { preHandler: requireAuth }, async (request, reply) => {
    const { userId, sessionId } = request.auth!;
    const current = await store.getLockout(userId);
    const nextCount = current.failedCount + 1;

    if (nextCount >= config.maxVoiceFailures) {
      const lockedUntil = new Date(Date.now() + config.lockoutMinutes * 60_000).toISOString();
      await store.setLockout({ userId, failedCount: nextCount, lockedUntil });
      await store.revokeAllUserSessions(userId);
      taskRunner.abortAllForSession(sessionId);

      await audit.record(userId, 'voice_lockout_triggered', {
        failedCount: nextCount,
        lockedUntil,
      });

      events.publish({
        type: 'security_alert',
        userId,
        payload: {
          severity: 'high',
          reason: 'Repeated voice verification failures',
          failedCount: nextCount,
          lockedUntil,
        },
      });

      return reply.code(423).send({
        locked: true,
        failedCount: nextCount,
        lockedUntil,
        message: 'Too many voice mismatches. Friday is locked and your phone has been alerted.',
      });
    }

    await store.setLockout({ userId, failedCount: nextCount, lockedUntil: null });
    await audit.record(userId, 'voice_mismatch', { failedCount: nextCount });
    return reply.send({
      locked: false,
      failedCount: nextCount,
      remainingAttempts: config.maxVoiceFailures - nextCount,
    });
  });

  app.post('/api/tasks/:taskId/abort', { preHandler: requireAuth }, async (request, reply) => {
    const { taskId } = request.params as { taskId: string };
    const aborted = taskRunner.abortTask(taskId, 'user_abort');
    await audit.record(request.auth!.userId, 'task_abort_requested', { taskId, aborted });
    return reply.send({ taskId, aborted });
  });

  app.post('/api/tasks/:taskId/undo', { preHandler: requireAuth }, async (request, reply) => {
    const { taskId } = request.params as { taskId: string };
    const undo = await taskRunner.undoTask(request.auth!.userId, taskId);
    return reply.send({ taskId, ...undo });
  });

  app.get('/api/tasks/history', { preHandler: requireAuth }, async (request, reply) => {
    const tasks = await store.listTasks(request.auth!.userId, 50);
    return reply.send({ tasks });
  });

  app.get('/api/permissions', { preHandler: requireAuth }, async (request, reply) => {
    const permissions = await store.listPermissions(request.auth!.userId);
    return reply.send({ permissions });
  });

  app.post('/api/permissions', { preHandler: requireAuth }, async (request, reply) => {
    const body = z
      .object({ actionType: z.string().min(1), allowed: z.boolean() })
      .safeParse(request.body);
    if (!body.success) return reply.code(400).send({ error: body.error.message });
    await store.setPermission(request.auth!.userId, body.data.actionType, body.data.allowed);
    await audit.record(request.auth!.userId, 'permission_updated', body.data);
    return reply.send({ updated: true, ...body.data });
  });
}
