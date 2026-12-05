const CHALLENGE_WORDS = [
  'amber', 'breeze', 'canyon', 'delta', 'echo', 'falcon', 'glacier', 'harbor',
  'indigo', 'jasper', 'kettle', 'lantern', 'meadow', 'nebula', 'olive', 'pebble',
  'quartz', 'ripple', 'saffron', 'timber', 'velvet', 'willow', 'zenith', 'cobalt',
  'prism', 'orbit', 'summit', 'coral', 'maple', 'silver', 'cinder', 'lotus',
] as const;

function randomIndex(max: number): number {
  const buf = new Uint32Array(1);
  globalThis.crypto.getRandomValues(buf);
  return (buf[0] ?? 0) % max;
}

/**
 * Section 6: Generates a fresh, non-secret challenge phrase (3 random words)
 * for single-attempt liveness and voice verification.
 */
export function generateChallengePhrase(wordCount = 3): string {
  const picked: string[] = [];
  for (let i = 0; i < wordCount; i += 1) {
    const word = CHALLENGE_WORDS[randomIndex(CHALLENGE_WORDS.length)] ?? 'amber';
    picked.push(word);
  }
  return picked.join(' ');
}

export function normalizeSpeechTokens(text: string): string[] {
  return text
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, ' ')
    .split(/\s+/)
    .filter(Boolean);
}

/**
 * Verifies that all challenge words were spoken in order (tolerating filler words around them).
 */
export function verifyChallengeTranscript(expectedPhrase: string, spokenTranscript: string): boolean {
  const expected = normalizeSpeechTokens(expectedPhrase);
  const spoken = normalizeSpeechTokens(spokenTranscript);
  if (expected.length === 0 || spoken.length < expected.length) {
    return false;
  }

  let expIdx = 0;
  for (const token of spoken) {
    if (token === expected[expIdx]) {
      expIdx += 1;
      if (expIdx === expected.length) {
        return true;
      }
    }
  }
  return false;
}
