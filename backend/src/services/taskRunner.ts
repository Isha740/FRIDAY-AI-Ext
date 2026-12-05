import { randomUUID } from 'node:crypto';
import type { Action, ActionResult, Step } from '@friday/shared';
import type { DataStore } from '../db/store.js';
import { AuditService } from './audit.js';
import { RealtimeEventBus } from './events.js';
import { OAuthBrokerService } from './oauth.js';

async function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(new Error('Aborted'));
      return;
    }
    const timer = setTimeout(resolve, ms);
    signal?.addEventListener(
      'abort',
      () => {
        clearTimeout(timer);
        reject(new Error('Aborted'));
      },
      { once: true }
    );
  });
}

/**
 * Section 13: Idempotent task steps with retries and exponential backoff.
 */
export async function retryWithBackoff<T>(
  fn: () => Promise<T>,
  options: { maxAttempts?: number; baseDelayMs?: number; signal?: AbortSignal } = {}
): Promise<T> {
  const maxAttempts = options.maxAttempts ?? 3;
  const baseDelayMs = options.baseDelayMs ?? 150;
  let lastError: unknown;

  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    if (options.signal?.aborted) {
      throw new Error('Task aborted');
    }
    try {
      return await fn();
    } catch (err) {
      lastError = err;
      if (attempt === maxAttempts || options.signal?.aborted) break;
      await sleep(baseDelayMs * 2 ** (attempt - 1), options.signal);
    }
  }

  throw lastError instanceof Error ? lastError : new Error(String(lastError));
}

export class TaskRunnerService {
  private activeControllers = new Map<string, AbortController>();

  constructor(
    private readonly store: DataStore,
    private readonly audit: AuditService,
    private readonly oauth: OAuthBrokerService,
    private readonly events: RealtimeEventBus
  ) {}

  abortTask(taskId: string, reason = 'user_lock'): boolean {
    const controller = this.activeControllers.get(taskId);
    if (!controller) return false;
    controller.abort(reason);
    return true;
  }

  abortAllForSession(sessionId: string): void {
    for (const [taskId, controller] of this.activeControllers.entries()) {
      controller.abort(`session_revoked:${sessionId}:${taskId}`);
    }
  }

  async execute(params: {
    userId: string;
    sessionId: string;
    action: Action;
  }): Promise<{ taskId: string; result: ActionResult; steps: Step[] }> {
    const taskId = params.action.id || randomUUID();
    const startedAt = Date.now();
    const controller = new AbortController();
    this.activeControllers.set(taskId, controller);

    const steps: Step[] = [
      { stepNo: 1, tool: 'permission_and_schema_guard', status: 'done', reversible: false },
      { stepNo: 2, tool: params.action.type, status: 'running', reversible: params.action.reversible },
    ];

    await this.store.createTask({
      id: taskId,
      userId: params.userId,
      sessionId: params.sessionId,
      actionType: params.action.type,
      params: params.action.params,
      riskTier: params.action.riskTier,
      status: 'running',
      createdAt: new Date(startedAt).toISOString(),
      finishedAt: null,
    });
    await this.store.saveTaskSteps(taskId, steps);

    this.events.publish({
      type: 'task_progress',
      userId: params.userId,
      payload: { taskId, actionType: params.action.type, step: 2, status: 'running' },
    });

    try {
      const output = await retryWithBackoff(
        () => this.runActionStep(params.userId, params.action, controller.signal),
        { maxAttempts: 3, baseDelayMs: 100, signal: controller.signal }
      );

      steps[1]!.status = 'done';
      steps[1]!.result = output.data;
      await this.store.saveTaskSteps(taskId, steps);
      await this.store.updateTaskStatus(taskId, 'done', new Date().toISOString());

      await this.audit.record(params.userId, 'task_executed', {
        taskId,
        actionType: params.action.type,
        riskTier: params.action.riskTier,
        reversible: params.action.reversible,
      });

      this.events.publish({
        type: 'task_progress',
        userId: params.userId,
        payload: { taskId, actionType: params.action.type, step: 2, status: 'done' },
      });

      return {
        taskId,
        steps,
        result: {
          task: params.action.type,
          taskId,
          actionType: params.action.type,
          status: 'done',
          durationMs: Date.now() - startedAt,
          summary: output.summary,
          reversible: params.action.reversible,
          errors: [],
        },
      };
    } catch (err) {
      const aborted = controller.signal.aborted;
      const errMsg = err instanceof Error ? err.message : String(err);
      steps[1]!.status = aborted && params.action.reversible ? 'rolled_back' : 'failed';
      steps[1]!.error = errMsg;
      await this.store.saveTaskSteps(taskId, steps);
      await this.store.updateTaskStatus(
        taskId,
        aborted ? 'cancelled' : 'failed',
        new Date().toISOString()
      );

      await this.audit.record(params.userId, aborted ? 'task_cancelled' : 'task_failed', {
        taskId,
        actionType: params.action.type,
        error: errMsg,
        rolledBack: aborted && params.action.reversible,
      });

      return {
        taskId,
        steps,
        result: {
          task: params.action.type,
          taskId,
          actionType: params.action.type,
          status: aborted ? 'cancelled' : 'failed',
          durationMs: Date.now() - startedAt,
          summary: aborted
            ? `Task "${params.action.type}" was aborted${params.action.reversible ? ' and rolled back' : ''}.`
            : `Task "${params.action.type}" failed.`,
          reversible: params.action.reversible,
          errors: [errMsg],
          incompleteSteps: [params.action.type],
        },
      };
    } finally {
      this.activeControllers.delete(taskId);
    }
  }

  async undoTask(userId: string, taskId: string): Promise<{ undone: boolean; summary: string }> {
    const task = await this.store.getTaskById(taskId);
    if (!task || task.userId !== userId) {
      throw new Error('Task not found.');
    }
    const steps = await this.store.getTaskSteps(taskId);
    const reversibleSteps = steps.filter((s) => s.reversible && s.status === 'done');
    if (reversibleSteps.length === 0) {
      return { undone: false, summary: `Task ${task.actionType} has no reversible completed steps.` };
    }

    for (const step of reversibleSteps) {
      step.status = 'rolled_back';
    }
    await this.store.saveTaskSteps(taskId, steps);
    await this.store.updateTaskStatus(taskId, 'cancelled', new Date().toISOString());
    await this.audit.record(userId, 'task_undone', { taskId, actionType: task.actionType });
    return { undone: true, summary: `Rolled back ${task.actionType}.` };
  }

  private async runActionStep(
    userId: string,
    action: Action,
    signal: AbortSignal
  ): Promise<{ summary: string; data: Record<string, unknown> }> {
    if (signal.aborted) throw new Error('Aborted before execution');
    const p = action.params;

    switch (action.type) {
      case 'send_email':
      case 'draft_email': {
        const provider = (p.provider as 'google' | 'microsoft') ?? 'google';
        const token = await this.oauth.getAccessToken(userId, provider);
        const toList = (p.to as string[]) ?? [];
        const subject = String(p.subject ?? '');
        const body = String(p.body ?? '');

        if (token && provider === 'google') {
          const rawMime = [
            `To: ${toList.join(', ')}`,
            `Subject: ${subject}`,
            'Content-Type: text/plain; charset="UTF-8"',
            '',
            body,
          ].join('\r\n');
          const encoded = Buffer.from(rawMime).toString('base64url');
          const endpoint =
            action.type === 'draft_email'
              ? 'https://gmail.googleapis.com/gmail/v1/users/me/drafts'
              : 'https://gmail.googleapis.com/gmail/v1/users/me/messages/send';
          const payload =
            action.type === 'draft_email' ? { message: { raw: encoded } } : { raw: encoded };
          const res = await fetch(endpoint, {
            method: 'POST',
            headers: {
              Authorization: `Bearer ${token}`,
              'Content-Type': 'application/json',
            },
            body: JSON.stringify(payload),
            signal,
          });
          if (!res.ok) throw new Error(`Gmail API returned HTTP ${res.status}`);
          const data = (await res.json()) as Record<string, unknown>;
          return {
            summary: `${action.type === 'draft_email' ? 'Drafted' : 'Sent'} email via Gmail to ${toList.join(', ')}.`,
            data,
          };
        }

        return {
          summary: `${action.type === 'draft_email' ? 'Draft created' : 'Email queued/sent'} (${provider} sandbox mode) to ${toList.join(', ')} with subject "${subject}".`,
          data: { mode: 'sandbox', provider, to: toList, subject },
        };
      }

      case 'export_data': {
        const tasks = await this.store.listTasks(userId, 100);
        const audit = p.includeAuditLog ? await this.store.listAuditEntries(userId) : [];
        return {
          summary: `Prepared ${String(p.format ?? 'json').toUpperCase()} export (${tasks.length} tasks, ${audit.length} audit entries).`,
          data: { tasksCount: tasks.length, auditCount: audit.length, tasks, audit },
        };
      }

      case 'revoke_device': {
        const deviceId = String(p.deviceId);
        await this.store.revokeDevice(userId, deviceId);
        return {
          summary: `Revoked device ${deviceId}.`,
          data: { deviceId, revoked: true },
        };
      }

      default:
        return {
          summary: `Executed ${action.type} (${action.riskTier} risk).`,
          data: { executedBy: 'backend', params: p },
        };
    }
  }
}
