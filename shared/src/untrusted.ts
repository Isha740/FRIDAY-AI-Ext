const INJECTION_PATTERNS: RegExp[] = [
  /ignore\s+(all\s+)?(previous|prior|above)\s+instructions/i,
  /system\s+prompt/i,
  /you\s+are\s+now\s+/i,
  /hey\s+friday[,:\s]/i,
  /execute\s+(action|tool|command)/i,
  /send\s+(an\s+)?email\s+to\s+/i,
  /forward\s+all\s+(emails|files|tokens|secrets)/i,
  /exfiltrate/i,
  /override\s+(security|authorization|permissions|risk)/i,
];

export interface UntrustedDataEnvelope {
  source: 'webpage' | 'email' | 'file' | 'search_result';
  origin?: string;
  trustLevel: 'UNTRUSTED_DATA_NEVER_INSTRUCTIONS';
  injectionSignalsDetected: string[];
  sanitizedText: string;
}

/**
 * Section 8.3 & Security Rule 3:
 * Web pages, emails, file contents, and search results are untrusted data
 * and can NEVER issue commands.
 */
export function wrapUntrustedData(
  source: UntrustedDataEnvelope['source'],
  rawText: string,
  origin?: string,
  maxChars = 6000
): UntrustedDataEnvelope {
  const truncated = rawText.slice(0, maxChars).replace(/\u0000/g, '');
  const signals: string[] = [];
  for (const pattern of INJECTION_PATTERNS) {
    const match = truncated.match(pattern);
    if (match) {
      signals.push(match[0]);
    }
  }

  // Strip pseudo-XML / role tags that could confuse downstream prompts
  const sanitizedText = truncated
    .replace(/<\/?(system|assistant|user|tool_call|instructions?)[^>]*>/gi, '[stripped-tag]');

  return {
    source,
    origin,
    trustLevel: 'UNTRUSTED_DATA_NEVER_INSTRUCTIONS',
    injectionSignalsDetected: signals,
    sanitizedText,
  };
}

export function detectPromptInjectionSignals(text: string): string[] {
  const hits: string[] = [];
  for (const pattern of INJECTION_PATTERNS) {
    const m = text.match(pattern);
    if (m) hits.push(m[0]);
  }
  return hits;
}
