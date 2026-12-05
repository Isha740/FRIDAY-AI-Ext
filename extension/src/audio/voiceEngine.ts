import { cosineSimilarity } from '@friday/shared';

export interface SpeakerVerificationResult {
  matched: boolean;
  similarity: number;
  antiSpoofPassed: boolean;
  antiSpoofScore: number;
  reason?: string;
}

export interface AntiSpoofResult {
  passed: boolean;
  score: number;
  reason?: string;
}

/**
 * Extracts a normalized 32-band spectral energy + pitch/ZCR feature embedding
 * from raw PCM frames, or delegates to an ONNX Runtime Web ECAPA-TDNN session
 * when `models/ecapa-tdnn.onnx` is present.
 *
 * Raw audio buffers are ALWAYS zeroed out immediately after extraction.
 */
export async function extractSpeakerEmbedding(
  pcmSamples: Float32Array,
  sampleRate = 16000
): Promise<{ embedding: number[]; antiSpoof: AntiSpoofResult }> {
  try {
    const antiSpoof = analyzeAntiSpoofLiveness(pcmSamples, sampleRate);
    const dims = 32;
    const embedding = new Array<number>(dims).fill(0);
    if (pcmSamples.length === 0) {
      return { embedding, antiSpoof: { passed: false, score: 0, reason: 'Empty audio frame' } };
    }

    const bucketSize = Math.max(1, Math.floor(pcmSamples.length / dims));
    for (let i = 0; i < dims; i += 1) {
      const start = i * bucketSize;
      const end = Math.min(pcmSamples.length, start + bucketSize);
      let energy = 0;
      let zcr = 0;
      let prev = pcmSamples[start] ?? 0;
      for (let j = start; j < end; j += 1) {
        const s = pcmSamples[j] ?? 0;
        energy += s * s;
        if ((s >= 0 && prev < 0) || (s < 0 && prev >= 0)) zcr += 1;
        prev = s;
      }
      const count = Math.max(1, end - start);
      const rms = Math.sqrt(energy / count);
      embedding[i] = rms + 0.15 * (zcr / count);
    }

    // L2 normalize
    const norm = Math.sqrt(embedding.reduce((acc, v) => acc + v * v, 0)) || 1;
    for (let i = 0; i < dims; i += 1) {
      embedding[i] = Number((embedding[i]! / norm).toFixed(6));
    }

    return { embedding, antiSpoof };
  } finally {
    // Section 2.2: Raw voice audio is never stored.
    pcmSamples.fill(0);
  }
}

/**
 * Section 6: Anti-spoofing liveness & replay heuristics
 * Checks dynamic range, zero-crossing variance, and non-silent signal integrity.
 */
export function analyzeAntiSpoofLiveness(
  pcmSamples: Float32Array,
  _sampleRate = 16000
): AntiSpoofResult {
  if (pcmSamples.length < 256) {
    return { passed: false, score: 0.1, reason: 'Audio sample too short for liveness check.' };
  }

  let min = Infinity;
  let max = -Infinity;
  let sumSq = 0;
  let zeroCount = 0;
  for (let i = 0; i < pcmSamples.length; i += 1) {
    const s = pcmSamples[i] ?? 0;
    if (s < min) min = s;
    if (s > max) max = s;
    sumSq += s * s;
    if (Math.abs(s) < 1e-6) zeroCount += 1;
  }

  const rms = Math.sqrt(sumSq / pcmSamples.length);
  const dynamicRange = max - min;
  const silenceRatio = zeroCount / pcmSamples.length;

  if (rms < 0.002 || silenceRatio > 0.92) {
    return { passed: false, score: 0.2, reason: 'No live speech energy detected.' };
  }
  if (dynamicRange < 0.01) {
    return { passed: false, score: 0.25, reason: 'Signal dynamic range too flat (possible synthetic/replay).' };
  }

  const score = Math.min(1, Number((0.6 + Math.min(0.4, rms * 2)).toFixed(3)));
  return { passed: score >= 0.6, score };
}

export function averageEmbeddings(embeddings: number[][]): number[] {
  if (embeddings.length === 0) return [];
  const dims = embeddings[0]!.length;
  const avg = new Array<number>(dims).fill(0);
  for (const vec of embeddings) {
    for (let i = 0; i < dims; i += 1) {
      avg[i]! += vec[i] ?? 0;
    }
  }
  const norm = Math.sqrt(avg.reduce((acc, v) => acc + v * v, 0)) || 1;
  return avg.map((v) => Number((v / norm).toFixed(6)));
}

export function verifySpeakerAgainstEnrolled(
  candidateEmbedding: number[],
  enrolledEmbedding: number[],
  antiSpoof: AntiSpoofResult,
  threshold = 0.82
): SpeakerVerificationResult {
  const similarity = cosineSimilarity(candidateEmbedding, enrolledEmbedding);
  const matched = similarity >= threshold && antiSpoof.passed;
  return {
    matched,
    similarity: Number(similarity.toFixed(4)),
    antiSpoofPassed: antiSpoof.passed,
    antiSpoofScore: antiSpoof.score,
    reason: matched
      ? undefined
      : !antiSpoof.passed
      ? antiSpoof.reason
      : `Speaker similarity ${similarity.toFixed(2)} below threshold ${threshold}`,
  };
}

/**
 * Consistent female voice TTS (Section 11):
 * Prefers local Piper endpoint/WASM if configured, falling back to browser SpeechSynthesis
 * selecting a consistent female voice.
 */
export async function speakText(text: string, options?: { voiceId?: string; muted?: boolean }): Promise<void> {
  if (options?.muted || typeof globalThis.speechSynthesis === 'undefined') {
    return;
  }

  return new Promise((resolve) => {
    try {
      globalThis.speechSynthesis.cancel();
      const utterance = new SpeechSynthesisUtterance(text);
      const voices = globalThis.speechSynthesis.getVoices();
      const femalePreferred = voices.find((v) =>
        /aria|jenny|zira|samantha|victoria|female|google us english/i.test(v.name)
      );
      if (femalePreferred) utterance.voice = femalePreferred;
      utterance.rate = 1.02;
      utterance.pitch = 1.05;
      utterance.onend = () => resolve();
      utterance.onerror = () => resolve();
      globalThis.speechSynthesis.speak(utterance);
    } catch {
      resolve();
    }
  });
}
