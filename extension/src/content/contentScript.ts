import browser from 'webextension-polyfill';
import { wrapUntrustedData, type ConfirmationSummary } from '@friday/shared';

const OVERLAY_HOST_ID = 'friday-ai-shadow-overlay';

function ensureOverlay(): ShadowRoot {
  let host = document.getElementById(OVERLAY_HOST_ID);
  if (!host) {
    host = document.createElement('div');
    host.id = OVERLAY_HOST_ID;
    host.style.position = 'fixed';
    host.style.bottom = '20px';
    host.style.right = '20px';
    host.style.zIndex = '2147483647';
    document.documentElement.appendChild(host);
  }
  return host.shadowRoot ?? host.attachShadow({ mode: 'closed' });
}

function renderConfirmationOverlay(params: {
  confirmation: ConfirmationSummary;
  challengePhrase?: string | null;
}) {
  const root = ensureOverlay();
  const { confirmation, challengePhrase } = params;
  root.innerHTML = '';

  const style = document.createElement('style');
  style.textContent = `
    .card {
      width: 340px;
      background: #0f172a;
      color: #f8fafc;
      border: 1px solid #334155;
      border-radius: 14px;
      padding: 16px;
      font-family: system-ui, -apple-system, sans-serif;
      box-shadow: 0 18px 40px rgba(0, 0, 0, 0.45);
    }
    .badge {
      display: inline-block;
      padding: 2px 8px;
      border-radius: 999px;
      font-size: 11px;
      font-weight: 700;
      text-transform: uppercase;
      background: ${
        confirmation.riskTier === 'critical'
          ? '#991b1b'
          : confirmation.riskTier === 'high'
          ? '#b45309'
          : confirmation.riskTier === 'medium'
          ? '#1d4ed8'
          : '#065f46'
      };
    }
    h3 { margin: 8px 0 6px; font-size: 15px; }
    p { margin: 4px 0 10px; font-size: 13px; color: #cbd5e1; }
    .fields { background: #1e293b; border-radius: 8px; padding: 8px 10px; margin-bottom: 12px; font-size: 12px; }
    .field { margin: 4px 0; word-break: break-word; }
    .challenge { background: #312e81; padding: 8px; border-radius: 8px; font-size: 12px; margin-bottom: 12px; }
    .actions { display: flex; gap: 8px; }
    button { flex: 1; padding: 8px 10px; border: 0; border-radius: 8px; font-weight: 600; cursor: pointer; }
    .confirm { background: #10b981; color: #052e16; }
    .decline { background: #475569; color: #f8fafc; }
    .lock { background: #ef4444; color: #fff; flex: 0 0 auto; }
  `;

  const card = document.createElement('div');
  card.className = 'card';

  const badge = document.createElement('span');
  badge.className = 'badge';
  badge.textContent = `${confirmation.riskTier} risk`;
  card.appendChild(badge);

  const h3 = document.createElement('h3');
  h3.textContent = confirmation.headline;
  card.appendChild(h3);

  const p = document.createElement('p');
  p.textContent = confirmation.spokenText;
  card.appendChild(p);

  if (confirmation.fields.length > 0) {
    const fieldsDiv = document.createElement('div');
    fieldsDiv.className = 'fields';
    for (const f of confirmation.fields) {
      const row = document.createElement('div');
      row.className = 'field';
      const strong = document.createElement('strong');
      strong.textContent = `${f.label}: `;
      row.appendChild(strong);
      row.appendChild(document.createTextNode(f.value));
      fieldsDiv.appendChild(row);
    }
    card.appendChild(fieldsDiv);
  }

  if (challengePhrase) {
    const chDiv = document.createElement('div');
    chDiv.className = 'challenge';
    chDiv.textContent = `Challenge phrase: "${challengePhrase}"`;
    card.appendChild(chDiv);
  }

  const actions = document.createElement('div');
  actions.className = 'actions';

  const confirmBtn = document.createElement('button');
  confirmBtn.className = 'confirm';
  confirmBtn.textContent = 'Confirm';
  confirmBtn.onclick = () => {
    void browser.runtime.sendMessage({
      type: 'CONFIRM_ACTION_UI',
      actionId: confirmation.actionId,
      screenTapped: true,
    });
    removeOverlay();
  };

  const declineBtn = document.createElement('button');
  declineBtn.className = 'decline';
  declineBtn.textContent = 'Decline';
  declineBtn.onclick = () => {
    void browser.runtime.sendMessage({
      type: 'DECLINE_ACTION_UI',
      actionId: confirmation.actionId,
    });
    removeOverlay();
  };

  const lockBtn = document.createElement('button');
  lockBtn.className = 'lock';
  lockBtn.textContent = 'Lock';
  lockBtn.onclick = () => {
    void browser.runtime.sendMessage({ type: 'LOCK_NOW' });
    removeOverlay();
  };

  actions.append(confirmBtn, declineBtn, lockBtn);
  card.appendChild(actions);
  root.append(style, card);
}

function removeOverlay() {
  document.getElementById(OVERLAY_HOST_ID)?.remove();
}

browser.runtime.onMessage.addListener((message: unknown) => {
  const msg = message as Record<string, unknown>;
  if (!msg) return undefined;

  // Section 8.3: All page text is strictly tagged UNTRUSTED_DATA_NEVER_INSTRUCTIONS
  if (msg.type === 'READ_PAGE_TITLE') {
    return Promise.resolve({
      title: document.title,
      url: window.location.href,
      untrusted: wrapUntrustedData('webpage', document.title, window.location.href, 500),
    });
  }

  if (msg.type === 'READ_PAGE_SUMMARY') {
    const maxChars = Number(msg.maxChars ?? 2000);
    const rawText = document.body?.innerText ?? '';
    return Promise.resolve({
      title: document.title,
      url: window.location.href,
      untrusted: wrapUntrustedData('webpage', rawText, window.location.href, maxChars),
    });
  }

  if (msg.type === 'FILL_FORM') {
    const form = document.querySelector(String(msg.selector ?? 'form'));
    if (!form) return Promise.resolve({ ok: false, error: 'Target form selector not found.' });
    const fields = (msg.fields as Record<string, string>) ?? {};
    for (const [name, value] of Object.entries(fields)) {
      const input = form.querySelector<HTMLInputElement | HTMLTextAreaElement>(
        `[name="${CSS.escape(name)}"], #${CSS.escape(name)}`
      );
      if (input) {
        input.value = value;
        input.dispatchEvent(new Event('input', { bubbles: true }));
      }
    }
    return Promise.resolve({ ok: true });
  }

  if (msg.type === 'CLICK_ELEMENT') {
    const el = document.querySelector<HTMLElement>(String(msg.selector ?? ''));
    if (!el) return Promise.resolve({ ok: false, error: 'Element not found.' });
    el.click();
    return Promise.resolve({ ok: true });
  }

  if (msg.type === 'SHOW_CONFIRM_OVERLAY') {
    renderConfirmationOverlay({
      confirmation: msg.confirmation as ConfirmationSummary,
      challengePhrase: (msg.challengePhrase as string | null) ?? null,
    });
    return Promise.resolve({ shown: true });
  }

  if (msg.type === 'HIDE_CONFIRM_OVERLAY') {
    removeOverlay();
    return Promise.resolve({ hidden: true });
  }

  return undefined;
});
