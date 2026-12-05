import browser from 'webextension-polyfill';
import type { ConfirmationSummary, FridayState, RiskCheckRequirements, TaskRecord } from '@friday/shared';
import { getSettings, getVault } from '../storage/db.js';

interface Snapshot {
  state: FridayState;
  expiresAt: number;
  lockAfterTask: boolean;
  pendingChallengePhrase: string | null;
  pendingConfirmation: ConfirmationSummary | null;
  pendingRequirements: RiskCheckRequirements | null;
  pendingApprovalId: string | null;
  lastCaption: string;
}

const el = {
  stateBadge: document.getElementById('state-badge')!,
  captions: document.getElementById('captions-box')!,
  lockedView: document.getElementById('locked-view')!,
  unlockedView: document.getElementById('unlocked-view')!,
  unlockPasskeyBtn: document.getElementById('unlock-passkey-btn') as HTMLButtonElement,
  recoveryInput: document.getElementById('recovery-code-input') as HTMLInputElement,
  recoveryBtn: document.getElementById('recovery-unlock-btn') as HTMLButtonElement,
  onboardingBtn: document.getElementById('open-onboarding-btn') as HTMLButtonElement,
  settingsBtn: document.getElementById('settings-btn') as HTMLButtonElement,
  muteBtn: document.getElementById('mute-btn') as HTMLButtonElement,
  commandForm: document.getElementById('command-form') as HTMLFormElement,
  commandInput: document.getElementById('command-input') as HTMLInputElement,
  confirmCard: document.getElementById('confirm-card')!,
  confirmTitle: document.getElementById('confirm-title')!,
  confirmRisk: document.getElementById('confirm-risk')!,
  confirmSpoken: document.getElementById('confirm-spoken')!,
  confirmFields: document.getElementById('confirm-fields')!,
  challengeBox: document.getElementById('challenge-box')!,
  challengePhrase: document.getElementById('challenge-phrase')!,
  challengeInput: document.getElementById('challenge-input') as HTMLInputElement,
  confirmBtn: document.getElementById('confirm-btn') as HTMLButtonElement,
  declineBtn: document.getElementById('decline-btn') as HTMLButtonElement,
  approvalBox: document.getElementById('approval-box')!,
  checkApprovalBtn: document.getElementById('check-approval-btn') as HTMLButtonElement,
  lockNowBtn: document.getElementById('lock-now-btn') as HTMLButtonElement,
  completeLockBtn: document.getElementById('complete-lock-btn') as HTMLButtonElement,
  historyList: document.getElementById('history-list')!,
  sessionTimer: document.getElementById('session-timer')!,
};

function renderSnapshot(snap: Snapshot) {
  el.stateBadge.textContent = snap.state;
  el.stateBadge.className = `badge ${
    snap.state === 'LOCKED'
      ? 'badge-locked'
      : snap.state === 'LISTENING'
      ? 'badge-listening'
      : 'badge-active'
  }`;

  el.captions.textContent = snap.lastCaption;
  const isLocked = snap.state === 'LOCKED';
  el.lockedView.classList.toggle('hidden', !isLocked);
  el.unlockedView.classList.toggle('hidden', isLocked);

  if (snap.expiresAt > Date.now()) {
    const mins = Math.max(1, Math.round((snap.expiresAt - Date.now()) / 60_000));
    el.sessionTimer.textContent = `Session active (~${mins}m left)`;
  }

  const showConfirm = snap.state === 'AWAITING_CONFIRM' && snap.pendingConfirmation !== null;
  el.confirmCard.classList.toggle('hidden', !showConfirm);
  if (showConfirm && snap.pendingConfirmation) {
    el.confirmTitle.textContent = snap.pendingConfirmation.headline;
    el.confirmRisk.textContent = `${snap.pendingConfirmation.riskTier} risk`;
    el.confirmSpoken.textContent = snap.pendingConfirmation.spokenText;
    el.confirmFields.innerHTML = '';
    for (const f of snap.pendingConfirmation.fields) {
      const li = document.createElement('li');
      li.textContent = `${f.label}: ${f.value}`;
      el.confirmFields.appendChild(li);
    }
    const hasChallenge = Boolean(snap.pendingChallengePhrase);
    el.challengeBox.classList.toggle('hidden', !hasChallenge);
    if (snap.pendingChallengePhrase) {
      el.challengePhrase.textContent = snap.pendingChallengePhrase;
    }
  }

  el.approvalBox.classList.toggle('hidden', snap.state !== 'AWAITING_APPROVAL');
}

async function refreshHistory() {
  const res = (await browser.runtime.sendMessage({ type: 'LIST_HISTORY' })) as {
    tasks: TaskRecord[];
  };
  el.historyList.innerHTML = '';
  for (const t of res.tasks ?? []) {
    const li = document.createElement('li');
    li.className = 'history-item';
    const label = document.createElement('span');
    label.textContent = `${t.action.type} · ${t.status}`;
    li.appendChild(label);

    if (t.action.reversible && t.status === 'done') {
      const undo = document.createElement('button');
      undo.className = 'undo-btn';
      undo.textContent = 'Undo';
      undo.onclick = async () => {
        await browser.runtime.sendMessage({ type: 'UNDO_TASK', taskId: t.id });
        await refreshHistory();
      };
      li.appendChild(undo);
    }
    el.historyList.appendChild(li);
  }
}

async function unlockViaPasskey() {
  const settings = await getSettings();
  const vault = await getVault();
  if (!vault) {
    await browser.runtime.openOptionsPage();
    return;
  }

  try {
    const optRes = await fetch(`${settings.backendUrl}/api/auth/passkey/login/options`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: settings.username }),
    });
    if (!optRes.ok) {
      el.captions.textContent = 'Passkey options failed; check backend or use recovery code.';
      return;
    }
    const { userId, options } = (await optRes.json()) as {
      userId: string;
      options: PublicKeyCredentialRequestOptions;
    };

    const assertion = await navigator.credentials.get({ publicKey: options });
    if (!assertion) return;

    const verifyRes = await fetch(`${settings.backendUrl}/api/auth/passkey/login/verify`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        userId,
        deviceId: vault.deviceId,
        response: assertion,
      }),
    });

    if (!verifyRes.ok) {
      el.captions.textContent = 'Passkey verification failed.';
      return;
    }
    const data = (await verifyRes.json()) as {
      sessionId: string;
      sessionToken: string;
      expiresAt: string;
    };
    const snap = (await browser.runtime.sendMessage({
      type: 'UNLOCK_SESSION',
      ...data,
    })) as Snapshot;
    renderSnapshot(snap);
    await refreshHistory();
  } catch (err) {
    el.captions.textContent = `Passkey unlock error: ${err instanceof Error ? err.message : String(err)}`;
  }
}

el.unlockPasskeyBtn.onclick = () => void unlockViaPasskey();

el.recoveryBtn.onclick = async () => {
  const code = el.recoveryInput.value.trim();
  if (!code) return;
  const settings = await getSettings();
  const vault = await getVault();
  if (!vault) {
    await browser.runtime.openOptionsPage();
    return;
  }
  const res = await fetch(`${settings.backendUrl}/api/auth/recovery`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      username: settings.username,
      deviceId: vault.deviceId,
      recoveryCode: code,
    }),
  });
  if (!res.ok) {
    el.captions.textContent = 'Invalid or already used recovery code.';
    return;
  }
  const data = (await res.json()) as {
    sessionId: string;
    sessionToken: string;
    expiresAt: string;
  };
  const snap = (await browser.runtime.sendMessage({
    type: 'UNLOCK_SESSION',
    ...data,
  })) as Snapshot;
  renderSnapshot(snap);
  await refreshHistory();
};

el.openOnboardingBtn.onclick = () => void browser.runtime.openOptionsPage();
el.settingsBtn.onclick = () => void browser.runtime.openOptionsPage();

el.muteBtn.onclick = async () => {
  const res = (await browser.runtime.sendMessage({ type: 'TOGGLE_MUTE' })) as { muted: boolean };
  el.muteBtn.textContent = res.muted ? '🔇' : '🔊';
};

el.commandForm.onsubmit = async (e) => {
  e.preventDefault();
  const transcript = el.commandInput.value.trim();
  if (!transcript) return;
  el.commandInput.value = '';
  const snap = (await browser.runtime.sendMessage({
    type: 'SUBMIT_COMMAND',
    transcript,
  })) as Snapshot;
  if (snap?.state) renderSnapshot(snap);
  await refreshHistory();
};

el.confirmBtn.onclick = async () => {
  await browser.runtime.sendMessage({
    type: 'CONFIRM_ACTION_UI',
    spokenConfirmed: true,
    screenTapped: true,
    challengeTranscript: el.challengeInput.value.trim() || undefined,
    freshPasskeyTapped: true,
  });
  el.challengeInput.value = '';
  const snap = (await browser.runtime.sendMessage({ type: 'GET_SNAPSHOT' })) as Snapshot;
  renderSnapshot(snap);
  await refreshHistory();
};

el.declineBtn.onclick = async () => {
  const snap = (await browser.runtime.sendMessage({ type: 'DECLINE_ACTION_UI' })) as Snapshot;
  renderSnapshot(snap);
};

el.checkApprovalBtn.onclick = async () => {
  await browser.runtime.sendMessage({ type: 'CHECK_APPROVAL_STATUS' });
  const snap = (await browser.runtime.sendMessage({ type: 'GET_SNAPSHOT' })) as Snapshot;
  renderSnapshot(snap);
  await refreshHistory();
};

el.lockNowBtn.onclick = async () => {
  const snap = (await browser.runtime.sendMessage({ type: 'LOCK_NOW' })) as Snapshot;
  renderSnapshot(snap);
};

el.completeLockBtn.onclick = async () => {
  const snap = (await browser.runtime.sendMessage({ type: 'COMPLETE_AND_LOCK' })) as Snapshot;
  renderSnapshot(snap);
};

browser.runtime.onMessage.addListener((msg: unknown) => {
  const m = msg as { type?: string; payload?: Snapshot };
  if (m?.type === 'STATE_UPDATE' && m.payload) {
    renderSnapshot(m.payload);
  }
});

void (async () => {
  const settings = await getSettings();
  el.muteBtn.textContent = settings.muted ? '🔇' : '🔊';
  const snap = (await browser.runtime.sendMessage({ type: 'GET_SNAPSHOT' })) as Snapshot;
  renderSnapshot(snap);
  if (snap.state !== 'LOCKED') await refreshHistory();
})();
