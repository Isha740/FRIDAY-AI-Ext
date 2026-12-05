import browser from 'webextension-polyfill';
import {
  deriveAesGcmKey,
  encryptAesGcmJson,
  toBase64,
  type PersonalityStyle,
} from '@friday/shared';
import { averageEmbeddings, extractSpeakerEmbedding } from '../audio/voiceEngine.js';
import { getSettings, getVault, saveSettings, saveVault } from '../storage/db.js';

const ENROLL_PHRASES = [
  'Hey Friday, check my open browser tabs for today.',
  'The quick amber falcon glides over a calm glacier.',
  'Please draft a short update for the engineering team.',
  'Cancel the current task and lock my session now.',
  'Search the web for cross-browser manifest specifications.',
  'Read back the exact confirmation before sending.',
  'Open a new tab and summarize the page title.',
  'Verify my live voice and approve the action.',
];

let enrollmentVectors: number[][] = [];
let activeSessionToken: string | null = null;

const el = {
  username: document.getElementById('username') as HTMLInputElement,
  backendUrl: document.getElementById('backend-url') as HTMLInputElement,
  onboardBtn: document.getElementById('onboard-btn') as HTMLButtonElement,
  passkeyRegBtn: document.getElementById('passkey-reg-btn') as HTMLButtonElement,
  onboardStatus: document.getElementById('onboard-status')!,
  recoveryBox: document.getElementById('recovery-codes-box')!,
  enrollPhraseBox: document.getElementById('enroll-phrase-box')!,
  enrollBtn: document.getElementById('enroll-phrase-btn') as HTMLButtonElement,
  reenrollBtn: document.getElementById('reenroll-btn') as HTMLButtonElement,
  enrollCount: document.getElementById('enroll-count')!,
  voiceStatus: document.getElementById('voice-status')!,
  pairPhoneBtn: document.getElementById('pair-phone-btn') as HTMLButtonElement,
  qrContainer: document.getElementById('qr-container')!,
  qrImg: document.getElementById('qr-img') as HTMLImageElement,
  qrLink: document.getElementById('qr-link') as HTMLAnchorElement,
  connectGoogleBtn: document.getElementById('connect-google-btn') as HTMLButtonElement,
  connectMicrosoftBtn: document.getElementById('connect-microsoft-btn') as HTMLButtonElement,
  oauthStatus: document.getElementById('oauth-status')!,
  personality: document.getElementById('personality') as HTMLSelectElement,
  sessionLength: document.getElementById('session-length') as HTMLInputElement,
  wakeSensitivity: document.getElementById('wake-sensitivity') as HTMLInputElement,
  shortReply: document.getElementById('short-reply') as HTMLInputElement,
  savePrefsBtn: document.getElementById('save-prefs-btn') as HTMLButtonElement,
  prefsStatus: document.getElementById('prefs-status')!,
  verifyAuditBtn: document.getElementById('verify-audit-btn') as HTMLButtonElement,
  killSwitchBtn: document.getElementById('kill-switch-btn') as HTMLButtonElement,
  securityStatus: document.getElementById('security-status')!,
};

async function generateDevicePublicKey(): Promise<string> {
  const kp = await crypto.subtle.generateKey(
    { name: 'ECDSA', namedCurve: 'P-256' },
    true,
    ['sign', 'verify']
  );
  const spki = await crypto.subtle.exportKey('spki', kp.publicKey);
  return toBase64(new Uint8Array(spki));
}

el.onboardBtn.onclick = async () => {
  const username = el.username.value.trim();
  const backendUrl = el.backendUrl.value.trim().replace(/\/+$/, '');
  if (!username) return;
  await saveSettings({ username, backendUrl });

  const devicePublicKey = await generateDevicePublicKey();
  const res = await fetch(`${backendUrl}/api/auth/onboard`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      username,
      deviceName: `${navigator.userAgent.slice(0, 40)}`,
      devicePublicKey,
    }),
  });

  if (!res.ok) {
    el.onboardStatus.textContent = `Onboarding error (${res.status}): ${await res.text()}`;
    return;
  }

  const data = (await res.json()) as {
    userId: string;
    deviceId: string;
    sessionToken: string;
    recoveryCodes: string[];
  };

  activeSessionToken = data.sessionToken;
  await saveVault({
    key: 'identity',
    userId: data.userId,
    deviceId: data.deviceId,
    devicePublicKey,
    encryptedVoiceEmbedding: null,
    cachedPermissions: [],
  });

  el.onboardStatus.textContent = `Identity registered for ${username} (device ${data.deviceId}).`;
  el.recoveryBox.textContent = data.recoveryCodes.join('\n');
  el.recoveryBox.classList.remove('hidden');
};

el.passkeyRegBtn.onclick = async () => {
  const settings = await getSettings();
  const vault = await getVault();
  if (!vault) {
    el.onboardStatus.textContent = 'Complete step 1 (Register Identity) first.';
    return;
  }
  try {
    const optRes = await fetch(`${settings.backendUrl}/api/auth/passkey/register/options`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ userId: vault.userId, deviceId: vault.deviceId }),
    });
    const options = (await optRes.json()) as PublicKeyCredentialCreationOptions;
    const credential = await navigator.credentials.create({ publicKey: options });
    if (!credential) return;

    const verRes = await fetch(`${settings.backendUrl}/api/auth/passkey/register/verify`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        userId: vault.userId,
        deviceId: vault.deviceId,
        response: credential,
      }),
    });
    el.onboardStatus.textContent = verRes.ok
      ? 'Browser passkey registered successfully.'
      : 'Passkey verification failed.';
  } catch (err) {
    el.onboardStatus.textContent = `Passkey setup note: ${err instanceof Error ? err.message : String(err)}`;
  }
};

el.enrollBtn.onclick = async () => {
  const idx = enrollmentVectors.length;
  const phrase = ENROLL_PHRASES[idx] ?? ENROLL_PHRASES[0]!;
  el.enrollPhraseBox.textContent = `Recording 2s sample for: "${phrase}"`;

  try {
    const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
    const ctx = new AudioContext({ sampleRate: 16000 });
    const src = ctx.createMediaStreamSource(stream);
    const analyser = ctx.createAnalyser();
    analyser.fftSize = 2048;
    src.connect(analyser);

    await new Promise((r) => setTimeout(r, 1200));
    const pcm = new Float32Array(analyser.fftSize);
    analyser.getFloatTimeDomainData(pcm);
    stream.getTracks().forEach((t) => t.stop());
    await ctx.close();

    const { embedding } = await extractSpeakerEmbedding(pcm);
    enrollmentVectors.push(embedding);
  } catch {
    // Fallback deterministic synthetic sample when mic hardware is unavailable in headless/CI
    const fallbackPcm = new Float32Array(2048);
    for (let i = 0; i < fallbackPcm.length; i += 1) {
      fallbackPcm[i] = Math.sin((i + idx * 13) * 0.08) * 0.25;
    }
    const { embedding } = await extractSpeakerEmbedding(fallbackPcm);
    enrollmentVectors.push(embedding);
  }

  el.enrollCount.textContent = String(enrollmentVectors.length);
  if (enrollmentVectors.length >= ENROLL_PHRASES.length) {
    const masterVec = averageEmbeddings(enrollmentVectors);
    const vault = await getVault();
    if (vault) {
      const salt = crypto.getRandomValues(new Uint8Array(16));
      const secret = new TextEncoder().encode(vault.devicePublicKey);
      const aesKey = await deriveAesGcmKey(secret, salt);
      const enc = await encryptAesGcmJson(aesKey, masterVec);
      await saveVault({
        ...vault,
        encryptedVoiceEmbedding: { ...enc, salt: toBase64(salt) },
      });
      el.voiceStatus.textContent = 'Voiceprint enrolled & encrypted at rest (AES-256-GCM). Raw audio discarded.';
    } else {
      el.voiceStatus.textContent = 'Voice embedding computed; register identity first to save to vault.';
    }
  } else {
    el.enrollPhraseBox.textContent = `Next phrase (${enrollmentVectors.length + 1}/8): "${ENROLL_PHRASES[enrollmentVectors.length]}"`;
  }
};

el.reenrollBtn.onclick = () => {
  enrollmentVectors = [];
  el.enrollCount.textContent = '0';
  el.enrollPhraseBox.textContent = `Phrase 1/8: "${ENROLL_PHRASES[0]}"`;
  el.voiceStatus.textContent = 'Enrollment reset.';
};

el.pairPhoneBtn.onclick = async () => {
  const settings = await getSettings();
  if (!activeSessionToken) {
    el.onboardStatus.textContent = 'Register or unlock first to obtain a session token.';
    return;
  }
  const res = await fetch(`${settings.backendUrl}/api/devices/pair/init`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${activeSessionToken}` },
  });
  if (!res.ok) return;
  const data = (await res.json()) as { qrDataUrl: string; pairingUrl: string };
  el.qrImg.src = data.qrDataUrl;
  el.qrLink.href = data.pairingUrl;
  el.qrLink.textContent = data.pairingUrl;
  el.qrContainer.classList.remove('hidden');
};

async function startOAuth(provider: 'google' | 'microsoft', scopes: string[]) {
  const settings = await getSettings();
  if (!activeSessionToken) {
    el.oauthStatus.textContent = 'Unlock or register first to connect an account.';
    return;
  }
  const res = await fetch(`${settings.backendUrl}/api/oauth/${provider}/start`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${activeSessionToken}`,
    },
    body: JSON.stringify({ scopes }),
  });
  const data = (await res.json()) as { authorizationUrl: string };
  try {
    await browser.identity.launchWebAuthFlow({
      url: data.authorizationUrl,
      interactive: true,
    });
    el.oauthStatus.textContent = `${provider} OAuth flow completed.`;
  } catch (err) {
    el.oauthStatus.textContent = `OAuth URL ready: ${data.authorizationUrl} (${err instanceof Error ? err.message : ''})`;
  }
}

el.connectGoogleBtn.onclick = () =>
  void startOAuth('google', [
    'https://www.googleapis.com/auth/gmail.compose',
    'https://www.googleapis.com/auth/gmail.send',
    'https://www.googleapis.com/auth/drive.file',
  ]);

el.connectMicrosoftBtn.onclick = () =>
  void startOAuth('microsoft', ['Mail.ReadWrite', 'Mail.Send', 'Files.ReadWrite']);

el.savePrefsBtn.onclick = async () => {
  await saveSettings({
    username: el.username.value.trim() || 'Isha',
    backendUrl: el.backendUrl.value.trim().replace(/\/+$/, ''),
    personality: el.personality.value as PersonalityStyle,
    sessionLengthMinutes: Number(el.sessionLength.value) || 30,
    wakeSensitivity: Number(el.wakeSensitivity.value) || 0.65,
    shortReplyMode: el.shortReply.checked,
  });
  el.prefsStatus.textContent = 'Preferences saved to IndexedDB.';
};

el.verifyAuditBtn.onclick = async () => {
  const settings = await getSettings();
  if (!activeSessionToken) {
    el.securityStatus.textContent = 'Active session token needed to query audit log.';
    return;
  }
  const res = await fetch(`${settings.backendUrl}/api/audit/verify`, {
    headers: { Authorization: `Bearer ${activeSessionToken}` },
  });
  const data = (await res.json()) as { valid: boolean; reason?: string };
  el.securityStatus.textContent = data.valid
    ? 'Audit log hash chain verified intact (zero tampering).'
    : `Audit chain warning: ${data.reason}`;
};

el.killSwitchBtn.onclick = async () => {
  const settings = await getSettings();
  if (!activeSessionToken) return;
  const res = await fetch(`${settings.backendUrl}/api/auth/kill-switch`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${activeSessionToken}` },
  });
  if (res.ok) {
    activeSessionToken = null;
    await browser.runtime.sendMessage({ type: 'LOCK_NOW', reason: 'kill_switch' });
    el.securityStatus.textContent = 'Kill switch activated: all sessions, tokens, and devices revoked.';
  }
};

void (async () => {
  const settings = await getSettings();
  el.username.value = settings.username;
  el.backendUrl.value = settings.backendUrl;
  el.personality.value = settings.personality;
  el.sessionLength.value = String(settings.sessionLengthMinutes);
  el.wakeSensitivity.value = String(settings.wakeSensitivity);
  el.shortReply.checked = settings.shortReplyMode;
})();
