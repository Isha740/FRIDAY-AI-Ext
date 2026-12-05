import { getRequiredChecks } from './riskTable.js';
import type { Action, FridayState, Session } from './types.js';

export interface VerificationEvidence {
  voiceMatched: boolean;
  challengePassed: boolean;
  antiSpoofPassed: boolean;
  fallbackPasskeyUsed?: boolean;
}

export interface ConfirmationEvidence {
  spokenConfirmed: boolean;
  screenTapped: boolean;
  freshPasskeyTapped?: boolean;
}

export type StateTransitionListener = (event: {
  from: FridayState;
  to: FridayState;
  reason: string;
  session: Session | null;
  action: Action | null;
}) => void;

export class StateTransitionError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'StateTransitionError';
  }
}

/**
 * Section 4: Friday's deterministic state machine.
 * All authorization lives in this state machine, in code, NEVER in the LLM.
 */
export class FridayStateMachine {
  private state: FridayState = 'LOCKED';
  private session: Session | null = null;
  private currentAction: Action | null = null;
  private verificationFailures = 0;
  private readonly maxVerificationFailures: number;
  private listeners = new Set<StateTransitionListener>();
  private lockPendingAfterReport = false;

  constructor(options?: { maxVerificationFailures?: number }) {
    this.maxVerificationFailures = options?.maxVerificationFailures ?? 3;
  }

  getState(): FridayState {
    return this.state;
  }

  getSession(): Session | null {
    return this.session;
  }

  getCurrentAction(): Action | null {
    return this.currentAction;
  }

  getVerificationFailures(): number {
    return this.verificationFailures;
  }

  isLocked(): boolean {
    return this.state === 'LOCKED';
  }

  subscribe(listener: StateTransitionListener): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  private transition(to: FridayState, reason: string): void {
    const from = this.state;
    this.state = to;
    for (const listener of this.listeners) {
      listener({
        from,
        to,
        reason,
        session: this.session,
        action: this.currentAction,
      });
    }
  }

  private assertNotExpired(): void {
    if (this.session && Date.now() > this.session.expiresAt) {
      this.forceLock('session_expired');
      throw new StateTransitionError('Session expired; Friday is locked.');
    }
  }

  unlock(params: { id: string; userId: string; deviceId: string; ttlMs: number }): Session {
    if (this.state !== 'LOCKED') {
      throw new StateTransitionError(`Cannot unlock from state ${this.state}`);
    }
    this.verificationFailures = 0;
    this.lockPendingAfterReport = false;
    this.currentAction = null;
    this.session = {
      id: params.id,
      userId: params.userId,
      deviceId: params.deviceId,
      state: 'UNLOCKED_IDLE',
      expiresAt: Date.now() + params.ttlMs,
      lockAfterTask: false,
      abort: new AbortController(),
    };
    this.transition('UNLOCKED_IDLE', 'passkey_unlock');
    return this.session;
  }

  wake(): void {
    if (this.state !== 'UNLOCKED_IDLE') {
      throw new StateTransitionError(`Cannot wake from state ${this.state}`);
    }
    this.assertNotExpired();
    if (this.session?.lockAfterTask) {
      throw new StateTransitionError('Cannot accept new commands while lockAfterTask is pending.');
    }
    this.currentAction = null;
    this.transition('LISTENING', 'wake_word_detected');
  }

  listenTimeout(): void {
    if (this.state !== 'LISTENING') {
      throw new StateTransitionError(`Cannot time out listening from state ${this.state}`);
    }
    this.currentAction = null;
    this.transition('UNLOCKED_IDLE', 'listen_timeout');
  }

  commandParsed(action: Action): void {
    if (this.state !== 'LISTENING') {
      throw new StateTransitionError(`Cannot parse command in state ${this.state}`);
    }
    this.assertNotExpired();
    if (this.session?.lockAfterTask) {
      throw new StateTransitionError('New commands refused because complete-and-lock is active.');
    }
    this.currentAction = action;
    this.transition('VERIFYING', `command_parsed:${action.type}`);
  }

  verify(evidence: VerificationEvidence): { outcome: 'passed' | 'retry' | 'lockout' } {
    if (this.state !== 'VERIFYING' || !this.currentAction) {
      throw new StateTransitionError(`Cannot verify in state ${this.state}`);
    }
    this.assertNotExpired();

    const req = getRequiredChecks(this.currentAction.riskTier);
    const voiceOk = (evidence.voiceMatched && evidence.antiSpoofPassed) || Boolean(evidence.fallbackPasskeyUsed);
    const challengeOk = !req.requiresChallengePhrase || evidence.challengePassed || Boolean(evidence.fallbackPasskeyUsed);

    if (voiceOk && challengeOk) {
      this.verificationFailures = 0;
      this.transition('AWAITING_CONFIRM', 'verification_passed');
      return { outcome: 'passed' };
    }

    this.verificationFailures += 1;
    if (this.verificationFailures >= this.maxVerificationFailures) {
      this.forceLock('verification_lockout');
      return { outcome: 'lockout' };
    }

    this.currentAction = null;
    this.transition('LISTENING', `verification_retry:${this.verificationFailures}`);
    return { outcome: 'retry' };
  }

  confirm(evidence: ConfirmationEvidence): 'EXECUTING' | 'AWAITING_APPROVAL' {
    if (this.state !== 'AWAITING_CONFIRM' || !this.currentAction) {
      throw new StateTransitionError(`Cannot confirm in state ${this.state}`);
    }
    this.assertNotExpired();

    const req = getRequiredChecks(this.currentAction.riskTier);
    if (req.requiresSpokenAndScreenConfirm) {
      if (!evidence.spokenConfirmed || !evidence.screenTapped) {
        throw new StateTransitionError(
          `Risk tier '${this.currentAction.riskTier}' requires both spoken and on-screen tap confirmation.`
        );
      }
    } else if (!evidence.spokenConfirmed && !evidence.screenTapped) {
      throw new StateTransitionError('Confirmation requires spoken or on-screen acceptance.');
    }

    if (req.requiresFreshPasskeyTap && !evidence.freshPasskeyTapped) {
      throw new StateTransitionError("Critical actions require a fresh passkey tap on this device.");
    }

    if (req.requiresPhoneApproval) {
      this.transition('AWAITING_APPROVAL', `awaiting_phone_approval:${this.currentAction.type}`);
      return 'AWAITING_APPROVAL';
    }

    this.transition('EXECUTING', `confirmed:${this.currentAction.type}`);
    return 'EXECUTING';
  }

  decline(): void {
    if (this.state !== 'AWAITING_CONFIRM') {
      throw new StateTransitionError(`Cannot decline in state ${this.state}`);
    }
    this.currentAction = null;
    this.transition('UNLOCKED_IDLE', 'user_declined');
  }

  phoneApproved(): void {
    if (this.state !== 'AWAITING_APPROVAL' || !this.currentAction) {
      throw new StateTransitionError(`Cannot approve from phone in state ${this.state}`);
    }
    this.assertNotExpired();
    this.transition('EXECUTING', `phone_approved:${this.currentAction.type}`);
  }

  phoneDeniedOrTimedOut(reason: 'denied' | 'timeout'): void {
    if (this.state !== 'AWAITING_APPROVAL') {
      throw new StateTransitionError(`Cannot deny/timeout phone approval in state ${this.state}`);
    }
    this.currentAction = null;
    this.transition('UNLOCKED_IDLE', `phone_approval_${reason}`);
  }

  executionDone(): void {
    if (this.state === 'EXECUTING') {
      this.transition('REPORTING', 'execution_completed');
      return;
    }
    if (this.state === 'COMPLETING_THEN_LOCK') {
      this.lockPendingAfterReport = true;
      this.transition('REPORTING', 'execution_completed_pending_lock');
      return;
    }
    throw new StateTransitionError(`Cannot complete execution from state ${this.state}`);
  }

  reportDone(): FridayState {
    if (this.state !== 'REPORTING') {
      throw new StateTransitionError(`Cannot finish reporting from state ${this.state}`);
    }
    const shouldLock = this.lockPendingAfterReport || Boolean(this.session?.lockAfterTask);
    this.currentAction = null;
    if (shouldLock) {
      this.forceLock('complete_and_lock_finished');
      return 'LOCKED';
    }
    this.transition('UNLOCKED_IDLE', 'report_finished');
    return 'UNLOCKED_IDLE';
  }

  /**
   * Section 4 Lock Rule 1:
   * "Friday, lock" works in any unlocked state, takes priority over everything,
   * needs no confirmation, stops running tasks via abort signal, and locks.
   */
  lockNow(reason = 'manual_or_voice_lock'): 'LOCKED' | 'CANCELLING' {
    if (this.state === 'LOCKED') {
      return 'LOCKED';
    }
    if (this.state === 'EXECUTING' || this.state === 'COMPLETING_THEN_LOCK') {
      this.session?.abort.abort(reason);
      this.transition('CANCELLING', reason);
      return 'CANCELLING';
    }
    this.forceLock(reason);
    return 'LOCKED';
  }

  cancelDone(): void {
    if (this.state !== 'CANCELLING') {
      throw new StateTransitionError(`Cannot finish cancelling from state ${this.state}`);
    }
    this.forceLock('cancel_rollback_finished');
  }

  /**
   * Section 4 Lock Rule 3:
   * "Complete the ongoing task and lock" sets lockAfterTask = true,
   * refuses new commands, and locks immediately after speaking completion report.
   */
  completeAndLock(): void {
    if (this.state === 'LOCKED' || !this.session) {
      throw new StateTransitionError('Friday is already locked.');
    }
    this.session.lockAfterTask = true;
    this.lockPendingAfterReport = true;
    if (this.state === 'EXECUTING') {
      this.transition('COMPLETING_THEN_LOCK', 'complete_ongoing_task_and_lock');
    } else if (this.state === 'UNLOCKED_IDLE') {
      this.forceLock('no_ongoing_task_lock_immediately');
    }
  }

  idleOrScreenLock(reason = 'idle_or_screen_lock'): void {
    if (this.state === 'LOCKED') return;
    this.lockNow(reason);
  }

  private forceLock(reason: string): void {
    if (this.session) {
      this.session.abort.abort(reason);
      this.session.state = 'LOCKED';
    }
    this.session = null;
    this.currentAction = null;
    this.lockPendingAfterReport = false;
    this.transition('LOCKED', reason);
  }
}
