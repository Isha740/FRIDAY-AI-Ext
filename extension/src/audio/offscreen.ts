import browser from 'webextension-polyfill';
import {
  extractSpeakerEmbedding,
  speakText,
  verifySpeakerAgainstEnrolled,
} from './voiceEngine.js';

let micStream: MediaStream | null = null;
let audioCtx: AudioContext | null = null;
let wakeListenerActive = false;

async function startMicListener(sensitivity = 0.65): Promise<{ ok: boolean; error?: string }> {
  try {
    if (micStream) {
      wakeListenerActive = true;
      return { ok: true };
    }
    micStream = await navigator.mediaDevices.getUserMedia({
      audio: {
        echoCancellation: true,
        noiseSuppression: true,
        autoGainControl: true,
      },
    });
    audioCtx = new AudioContext({ sampleRate: 16000 });
    const source = audioCtx.createMediaStreamSource(micStream);
    const analyser = audioCtx.createAnalyser();
    analyser.fftSize = 1024;
    source.connect(analyser);

    wakeListenerActive = true;
    const buffer = new Float32Array(analyser.fftSize);

    const pollVad = () => {
      if (!wakeListenerActive) return;
      analyser.getFloatTimeDomainData(buffer);
      let sum = 0;
      for (let i = 0; i < buffer.length; i += 1) {
        const s = buffer[i] ?? 0;
        sum += s * s;
      }
      const rms = Math.sqrt(sum / buffer.length);
      // Zero buffer immediately
      buffer.fill(0);

      const threshold = Math.max(0.02, 0.12 * (1 - sensitivity * 0.6));
      if (rms > threshold) {
        void browser.runtime.sendMessage({
          type: 'AUDIO_VAD_ACTIVITY',
          rms,
        });
      }
      setTimeout(pollVad, 250);
    };

    pollVad();
    return { ok: true };
  } catch (err) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : 'Microphone access unavailable',
    };
  }
}

function stopMicListener(): void {
  wakeListenerActive = false;
  if (micStream) {
    for (const track of micStream.getTracks()) {
      track.stop();
    }
    micStream = null;
  }
  if (audioCtx) {
    void audioCtx.close();
    audioCtx = null;
  }
}

browser.runtime.onMessage.addListener((message: unknown) => {
  const msg = message as Record<string, unknown>;
  if (!msg || msg.target !== 'offscreen') return undefined;

  if (msg.type === 'START_WAKE_LISTENER') {
    return startMicListener(Number(msg.sensitivity ?? 0.65));
  }

  if (msg.type === 'STOP_WAKE_LISTENER') {
    stopMicListener();
    return Promise.resolve({ stopped: true });
  }

  if (msg.type === 'SPEAK_TEXT') {
    return speakText(String(msg.text ?? ''), {
      voiceId: typeof msg.voiceId === 'string' ? msg.voiceId : undefined,
      muted: Boolean(msg.muted),
    }).then(() => ({ spoken: true }));
  }

  if (msg.type === 'VERIFY_SPEAKER_FRAME') {
    const rawArray = Array.isArray(msg.samples) ? (msg.samples as number[]) : [];
    const enrolled = Array.isArray(msg.enrolledEmbedding)
      ? (msg.enrolledEmbedding as number[])
      : [];
    const pcm = new Float32Array(rawArray);
    return extractSpeakerEmbedding(pcm).then(({ embedding, antiSpoof }) =>
      verifySpeakerAgainstEnrolled(embedding, enrolled, antiSpoof)
    );
  }

  return undefined;
});
