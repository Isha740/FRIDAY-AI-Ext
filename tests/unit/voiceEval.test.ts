import { describe, expect, it } from 'vitest';
import {
  averageEmbeddings,
  extractSpeakerEmbedding,
  verifySpeakerAgainstEnrolled,
} from '../../extension/src/audio/voiceEngine.js';

function synthesizeSpeakerFrame(baseFreqHz: number, phaseOffset = 0, len = 4096): Float32Array {
  const buf = new Float32Array(len);
  for (let i = 0; i < len; i += 1) {
    const t = i / 16000;
    buf[i] =
      0.4 * Math.sin(2 * Math.PI * baseFreqHz * t + phaseOffset) +
      0.2 * Math.sin(2 * Math.PI * baseFreqHz * 2.1 * t);
  }
  return buf;
}

describe('Voice Authentication & FAR/FRR Evaluation', () => {
  it('zeroes raw PCM buffers after embedding extraction (never stores raw audio)', async () => {
    const raw = synthesizeSpeakerFrame(190);
    const { embedding, antiSpoof } = await extractSpeakerEmbedding(raw);
    expect(embedding).toHaveLength(32);
    expect(antiSpoof.passed).toBe(true);
    // Raw buffer must be wiped to zeroes
    expect(raw.every((v) => v === 0)).toBe(true);
  });

  it('maintains low False Reject Rate for owner and rejects flat/silent spoofed audio', async () => {
    const enrollFrames = [0, 0.2, 0.4, 0.6].map((p) => synthesizeSpeakerFrame(210, p));
    const enrollVecs = [];
    for (const frame of enrollFrames) {
      const { embedding } = await extractSpeakerEmbedding(frame);
      enrollVecs.push(embedding);
    }
    const enrolled = averageEmbeddings(enrollVecs);

    // Genuine owner attempts
    let falseRejects = 0;
    const ownerAttempts = 10;
    for (let i = 0; i < ownerAttempts; i += 1) {
      const frame = synthesizeSpeakerFrame(210 + (i % 3), i * 0.1);
      const { embedding, antiSpoof } = await extractSpeakerEmbedding(frame);
      const res = verifySpeakerAgainstEnrolled(embedding, enrolled, antiSpoof, 0.8);
      if (!res.matched) falseRejects += 1;
    }
    const frr = falseRejects / ownerAttempts;
    expect(frr).toBeLessThanOrEqual(0.1);

    // Silent / flat synthetic spoof attempt
    const flatSpoof = new Float32Array(4096).fill(0.0001);
    const { embedding: spoofVec, antiSpoof: spoofCheck } = await extractSpeakerEmbedding(flatSpoof);
    const spoofRes = verifySpeakerAgainstEnrolled(spoofVec, enrolled, spoofCheck, 0.8);
    expect(spoofRes.antiSpoofPassed).toBe(false);
    expect(spoofRes.matched).toBe(false);
  });
});
