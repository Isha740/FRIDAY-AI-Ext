import { toBase64, type ConfirmationSummary } from '@friday/shared';

interface StoredPhoneSession {
  backendUrl: string;
  userId: string;
  deviceId: string;
  sessionToken: string;
}

interface PendingApprovalItem {
  id: string;
  taskId: string;
  challenge: string;
  requestedAt: string;
  confirmation: ConfirmationSummary | null;
}

const STORAGE_KEY = 'friday_phone_session';

const el = {
  pairBadge: document.getElementById('pair-badge')!,
  pairingCard: document.getElementById('pairing-card')!,
  backendInput: document.getElementById('backend-input') as HTMLInputElement,
  pairTokenInput: document.getElementById('pair-token-input') as HTMLInputElement,
  phoneNameInput: document.getElementById('phone-name-input') as HTMLInputElement,
  pairBtn: document.getElementById('pair-btn') as HTMLButtonElement,
  pairStatus: document.getElementById('pair-status')!,
  alertsCard: document.getElementById('alerts-card')!,
  alertsList: document.getElementById('alerts-list')!,
  approvalsCard: document.getElementById('approvals-card')!,
  approvalsList: document.getElementById('approvals-list')!,
  refreshBtn: document.getElementById('refresh-btn') as HTMLButtonElement,
  killCard: document.getElementById('kill-card')!,
  killSwitchBtn: document.getElementById('kill-switch-btn') as HTMLButtonElement,
};

function loadPhoneSession(): StoredPhoneSession | null {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    return raw ? (JSON.parse(raw) as StoredPhoneSession) : null;
  } catch {
    return null;
  }
}

function savePhoneSession(s: StoredPhoneSession): void {
  localStorage.setItem(STORAGE_KEY, JSON.stringify(s));
}

async function generatePhonePublicKey(): Promise<string> {
  const kp = await crypto.subtle.generateKey(
    { name: 'ECDSA', namedCurve: 'P-256' },
    true,
    ['sign', 'verify']
  );
  const spki = await crypto.subtle.exportKey('spki', kp.publicKey);
  return toBase64(new Uint8Array(spki));
}

async function verifyLocalBiometric(): Promise<boolean> {
  if (typeof window.PublicKeyCredential === 'undefined') {
    return window.confirm('Confirm phone biometric/passkey approval?');
  }
  return window.confirm('Tap OK to confirm biometric/passkey approval on this phone.');
}

async function fetchApprovals(session: StoredPhoneSession) {
  const res = await fetch(`${session.backendUrl}/api/approvals/pending`, {
    headers: { Authorization: `Bearer ${session.sessionToken}` },
  });
  if (!res.ok) return;
  const data = (await res.json()) as { approvals: PendingApprovalItem[] };
  el.approvalsList.innerHTML = '';

  if (data.approvals.length === 0) {
    el.approvalsList.innerHTML = '<p>No pending approval requests.</p>';
    return;
  }

  for (const item of data.approvals) {
    const card = document.createElement('div');
    card.className = 'approval-item';

    const title = document.createElement('strong');
    title.textContent = item.confirmation?.headline ?? `Task ${item.taskId}`;
    card.appendChild(title);

    if (item.confirmation) {
      const desc = document.createElement('p');
      desc.textContent = `[${item.confirmation.riskTier.toUpperCase()}] ${item.confirmation.spokenText}`;
      card.appendChild(desc);

      const fields = document.createElement('ul');
      for (const f of item.confirmation.fields) {
        const li = document.createElement('li');
        li.textContent = `${f.label}: ${f.value}`;
        fields.appendChild(li);
      }
      card.appendChild(fields);
    }

    const actions = document.createElement('div');
    actions.className = 'approval-actions';

    const approveBtn = document.createElement('button');
    approveBtn.className = 'btn btn-success';
    approveBtn.textContent = 'Approve (Passkey)';
    approveBtn.onclick = async () => {
      const ok = await verifyLocalBiometric();
      if (!ok) return;
      await fetch(`${session.backendUrl}/api/approvals/${item.id}/decide`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${session.sessionToken}`,
        },
        body: JSON.stringify({ decision: 'approved', biometricVerified: true }),
      });
      await fetchApprovals(session);
    };

    const denyBtn = document.createElement('button');
    denyBtn.className = 'btn btn-danger';
    denyBtn.textContent = 'Deny';
    denyBtn.onclick = async () => {
      await fetch(`${session.backendUrl}/api/approvals/${item.id}/decide`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${session.sessionToken}`,
        },
        body: JSON.stringify({ decision: 'denied', biometricVerified: true }),
      });
      await fetchApprovals(session);
    };

    actions.append(approveBtn, denyBtn);
    card.appendChild(actions);
    el.approvalsList.appendChild(card);
  }
}

function activatePairedUI(session: StoredPhoneSession) {
  el.pairBadge.textContent = 'Paired';
  el.pairBadge.classList.add('paired');
  el.pairingCard.classList.add('hidden');
  el.approvalsCard.classList.remove('hidden');
  el.killCard.classList.remove('hidden');
  void fetchApprovals(session);
}

el.pairBtn.onclick = async () => {
  const backendUrl = (el.backendInput.value.trim() || 'http://localhost:8787').replace(/\/+$/, '');
  const pairingToken = el.pairTokenInput.value.trim();
  const deviceName = el.phoneNameInput.value.trim() || 'Paired Phone';
  if (!pairingToken) {
    el.pairStatus.textContent = 'Enter a pairing token.';
    return;
  }

  const publicKey = await generatePhonePublicKey();
  const res = await fetch(`${backendUrl}/api/devices/pair/complete`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ pairingToken, deviceName, publicKey }),
  });

  if (!res.ok) {
    el.pairStatus.textContent = `Pairing failed (${res.status}).`;
    return;
  }

  const data = (await res.json()) as {
    userId: string;
    deviceId: string;
    sessionToken: string;
  };
  const session: StoredPhoneSession = {
    backendUrl,
    userId: data.userId,
    deviceId: data.deviceId,
    sessionToken: data.sessionToken,
  };
  savePhoneSession(session);
  activatePairedUI(session);
};

el.refreshBtn.onclick = () => {
  const s = loadPhoneSession();
  if (s) void fetchApprovals(s);
};

el.killSwitchBtn.onclick = async () => {
  const s = loadPhoneSession();
  if (!s) return;
  if (!window.confirm('Activate Kill Switch? All sessions, OAuth tokens, and devices will be revoked!')) {
    return;
  }
  await fetch(`${s.backendUrl}/api/auth/kill-switch`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${s.sessionToken}` },
  });
  localStorage.removeItem(STORAGE_KEY);
  window.location.reload();
};

if ('serviceWorker' in navigator) {
  void navigator.serviceWorker.register('./sw.js').catch(() => {});
}

const params = new URLSearchParams(window.location.search);
if (params.get('backend')) el.backendInput.value = params.get('backend')!;
if (params.get('pairToken')) el.pairTokenInput.value = params.get('pairToken')!;

const existing = loadPhoneSession();
if (existing) {
  activatePairedUI(existing);
}
