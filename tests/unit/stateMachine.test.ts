import { describe, expect, it } from 'vitest';
import { FridayStateMachine, StateTransitionError, validateAction } from '@friday/shared';

describe('FridayStateMachine', () => {
  it('starts in LOCKED state and blocks wake before passkey unlock', () => {
    const sm = new FridayStateMachine();
    expect(sm.getState()).toBe('LOCKED');
    expect(() => sm.wake()).toThrow(StateTransitionError);
  });

  it('transitions through full low-risk lifecycle and returns to UNLOCKED_IDLE', () => {
    const sm = new FridayStateMachine();
    sm.unlock({ id: 's1', userId: 'u1', deviceId: 'd1', ttlMs: 60_000 });
    expect(sm.getState()).toBe('UNLOCKED_IDLE');

    sm.wake();
    expect(sm.getState()).toBe('LISTENING');

    const res = validateAction({ type: 'open_tab', params: { url: 'https://example.com' } });
    expect(res.ok).toBe(true);
    if (!res.ok) return;

    sm.commandParsed(res.action);
    expect(sm.getState()).toBe('VERIFYING');

    const verifyRes = sm.verify({
      voiceMatched: true,
      antiSpoofPassed: true,
      challengePassed: true,
    });
    expect(verifyRes.outcome).toBe('passed');
    expect(sm.getState()).toBe('AWAITING_CONFIRM');

    const next = sm.confirm({ spokenConfirmed: true, screenTapped: false });
    expect(next).toBe('EXECUTING');
    expect(sm.getState()).toBe('EXECUTING');

    sm.executionDone();
    expect(sm.getState()).toBe('REPORTING');

    const after = sm.reportDone();
    expect(after).toBe('UNLOCKED_IDLE');
  });

  it('requires phone approval for high risk and fresh passkey tap for critical', () => {
    const sm = new FridayStateMachine();
    sm.unlock({ id: 's1', userId: 'u1', deviceId: 'd1', ttlMs: 60_000 });
    sm.wake();

    const high = validateAction({
      type: 'send_email',
      params: { to: ['a@b.com'], subject: 'Hi', body: 'Hello' },
    });
    expect(high.ok).toBe(true);
    if (!high.ok) return;

    sm.commandParsed(high.action);
    sm.verify({ voiceMatched: true, antiSpoofPassed: true, challengePassed: true });

    // Medium/High requires BOTH spoken and screen tap
    expect(() => sm.confirm({ spokenConfirmed: true, screenTapped: false })).toThrow(StateTransitionError);

    const next = sm.confirm({ spokenConfirmed: true, screenTapped: true });
    expect(next).toBe('AWAITING_APPROVAL');
    sm.phoneApproved();
    expect(sm.getState()).toBe('EXECUTING');

    // Critical requires freshPasskeyTapped
    const sm2 = new FridayStateMachine();
    sm2.unlock({ id: 's2', userId: 'u1', deviceId: 'd1', ttlMs: 60_000 });
    sm2.wake();
    const crit = validateAction({ type: 'export_data', params: { format: 'json' } });
    if (!crit.ok) throw new Error('unexpected');
    sm2.commandParsed(crit.action);
    sm2.verify({ voiceMatched: true, antiSpoofPassed: true, challengePassed: true });
    expect(() =>
      sm2.confirm({ spokenConfirmed: true, screenTapped: true, freshPasskeyTapped: false })
    ).toThrow(StateTransitionError);
    expect(
      sm2.confirm({ spokenConfirmed: true, screenTapped: true, freshPasskeyTapped: true })
    ).toBe('AWAITING_APPROVAL');
  });

  it('supports "Friday, lock" in any unlocked state and aborts execution', () => {
    const sm = new FridayStateMachine();
    const session = sm.unlock({ id: 's1', userId: 'u1', deviceId: 'd1', ttlMs: 60_000 });
    sm.wake();
    const act = validateAction({ type: 'search_web', params: { query: 'test' } });
    if (!act.ok) throw new Error('unexpected');
    sm.commandParsed(act.action);
    sm.verify({ voiceMatched: true, antiSpoofPassed: true, challengePassed: true });
    sm.confirm({ spokenConfirmed: true, screenTapped: true });
    expect(sm.getState()).toBe('EXECUTING');

    const outcome = sm.lockNow('voice_lock');
    expect(outcome).toBe('CANCELLING');
    expect(session.abort.signal.aborted).toBe(true);

    sm.cancelDone();
    expect(sm.getState()).toBe('LOCKED');
    expect(sm.getSession()).toBeNull();
  });

  it('supports "Complete the ongoing task and lock" (lockAfterTask flag)', () => {
    const sm = new FridayStateMachine();
    sm.unlock({ id: 's1', userId: 'u1', deviceId: 'd1', ttlMs: 60_000 });
    sm.wake();
    const act = validateAction({ type: 'search_web', params: { query: 'vitest' } });
    if (!act.ok) throw new Error('unexpected');
    sm.commandParsed(act.action);
    sm.verify({ voiceMatched: true, antiSpoofPassed: true, challengePassed: true });
    sm.confirm({ spokenConfirmed: true, screenTapped: true });

    sm.completeAndLock();
    expect(sm.getState()).toBe('COMPLETING_THEN_LOCK');
    expect(() => sm.wake()).toThrow(StateTransitionError);

    sm.executionDone();
    expect(sm.getState()).toBe('REPORTING');
    const finalState = sm.reportDone();
    expect(finalState).toBe('LOCKED');
  });

  it('locks out after 3 failed verification attempts', () => {
    const sm = new FridayStateMachine({ maxVerificationFailures: 3 });
    sm.unlock({ id: 's1', userId: 'u1', deviceId: 'd1', ttlMs: 60_000 });
    const act = validateAction({ type: 'open_tab', params: { url: 'https://example.com' } });
    if (!act.ok) throw new Error('unexpected');

    for (let i = 1; i <= 2; i += 1) {
      sm.wake();
      sm.commandParsed(act.action);
      const r = sm.verify({ voiceMatched: false, antiSpoofPassed: true, challengePassed: true });
      expect(r.outcome).toBe('retry');
      expect(sm.getState()).toBe('LISTENING');
      sm.listenTimeout();
    }

    sm.wake();
    sm.commandParsed(act.action);
    const third = sm.verify({ voiceMatched: false, antiSpoofPassed: true, challengePassed: true });
    expect(third.outcome).toBe('lockout');
    expect(sm.getState()).toBe('LOCKED');
  });
});
