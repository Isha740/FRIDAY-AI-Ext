import { describe, expect, it } from 'vitest';
import {
  buildConfirmationSummary,
  checkActionPermissions,
  generateChallengePhrase,
  getRequiredChecks,
  getRiskTier,
  validateAction,
  verifyChallengeTranscript,
} from '@friday/shared';

describe('Static Risk Table, Schemas & Permission Checks', () => {
  it('assigns risk tier from static code table and fails closed on unknown actions', () => {
    expect(getRiskTier('open_tab')).toBe('low');
    expect(getRiskTier('draft_email')).toBe('medium');
    expect(getRiskTier('send_email')).toBe('high');
    expect(getRiskTier('export_data')).toBe('critical');
    expect(getRiskTier('arbitrary_evil_tool')).toBe('critical');

    const req = getRequiredChecks('high');
    expect(req.requiresChallengePhrase).toBe(true);
    expect(req.requiresPhoneApproval).toBe(true);
    expect(req.requiresFreshPasskeyTap).toBe(false);
  });

  it('generates deterministic confirmation text from structured fields only', () => {
    const parsed = validateAction({
      type: 'send_email',
      params: {
        provider: 'google',
        to: ['alice@example.com'],
        subject: 'Q4 Report',
        body: 'Attached is the Q4 summary.',
      },
    });
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;

    const summary = buildConfirmationSummary(parsed.action);
    expect(summary.riskTier).toBe('high');
    expect(summary.spokenText).toContain('alice@example.com');
    expect(summary.spokenText).toContain('Q4 Report');
    expect(summary.fields.some((f) => f.label === 'To' && f.value === 'alice@example.com')).toBe(true);
  });

  it('explains denied permissions and lists current capabilities (F8)', () => {
    const parsed = validateAction({
      type: 'send_email',
      params: { to: ['bob@example.com'], subject: 'Hi', body: 'Test' },
    });
    if (!parsed.ok) throw new Error('unexpected');

    const check = checkActionPermissions(parsed.action, [
      { actionType: 'draft_email', allowed: true, grantedAt: Date.now() },
    ]);
    expect(check.allowed).toBe(false);
    expect(check.missingAction).toBe('send_email');
    expect(check.explanation).toContain('draft_email');
    expect(check.explanation).toContain('open_tab');
  });

  it('verifies single-attempt random challenge phrases', () => {
    const phrase = generateChallengePhrase(3);
    expect(phrase.split(' ')).toHaveLength(3);
    expect(verifyChallengeTranscript(phrase, `Um okay ${phrase} please`)).toBe(true);
    expect(verifyChallengeTranscript(phrase, 'completely wrong words')).toBe(false);
  });
});
