import type { ActionResult, PersonalityStyle } from './types.js';

export interface PersonaContext {
  username: string;
  personality: PersonalityStyle;
  shortReplyMode: boolean;
  hourOfDay?: number;
  retries?: number;
  repeatedRequest?: boolean;
}

export function getTimeGreeting(hour = new Date().getHours()): string {
  if (hour < 12) return 'Morning';
  if (hour < 17) return 'Afternoon';
  return 'Evening';
}

export function formatWakeGreeting(ctx: PersonaContext): string {
  const tod = getTimeGreeting(ctx.hourOfDay);
  if (ctx.shortReplyMode) {
    return `Hey ${ctx.username}. Listening.`;
  }
  switch (ctx.personality) {
    case 'playful':
      return `${tod}, ${ctx.username}! What mischief—uh, productive task—are we tackling?`;
    case 'professional':
      return `Good ${tod.toLowerCase()}, ${ctx.username}. How can I assist you?`;
    case 'balanced':
    default:
      return `Hey ${ctx.username}! Good ${tod.toLowerCase()}, what do you need?`;
  }
}

/**
 * Section 12: Offline / fallback template persona layer.
 * Failures are ALWAYS reported plainly; personality never hides errors or incomplete steps.
 */
export function formatFallbackPersonaReport(
  result: ActionResult,
  ctx: PersonaContext
): string {
  // Failures and cancelled/partial actions are always reported plainly.
  if (result.status === 'failed' || result.status === 'denied') {
    const errDetail = result.errors.length > 0 ? result.errors.join('; ') : 'Unknown error.';
    return `Sorry ${ctx.username}, "${result.task}" could not be completed: ${errDetail}`;
  }

  if (result.status === 'cancelled' || result.status === 'partial') {
    const incomplete =
      result.incompleteSteps && result.incompleteSteps.length > 0
        ? ` Not finished: ${result.incompleteSteps.join(', ')}.`
        : '';
    return `${ctx.username}, "${result.task}" was stopped before completion. ${result.summary}${incomplete}`;
  }

  if (ctx.shortReplyMode) {
    return `Done, ${ctx.username}. ${result.summary}`;
  }

  const seconds = (result.durationMs / 1000).toFixed(1);
  if (ctx.personality === 'playful') {
    if (ctx.repeatedRequest) {
      return `Ya ya, I know, I'm already on it—${result.summary} Took ${seconds}s. You're welcome, ${ctx.username}.`;
    }
    return `All wrapped up in ${seconds}s! ${result.summary} You're welcome, ${ctx.username}.`;
  }

  if (ctx.personality === 'professional') {
    return `Task completed in ${seconds}s, ${ctx.username}. ${result.summary}`;
  }

  return `Done in ${seconds}s, ${ctx.username}: ${result.summary}`;
}
