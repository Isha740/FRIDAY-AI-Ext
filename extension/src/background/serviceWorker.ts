import browser from 'webextension-polyfill';
import {
  buildConfirmationSummary,
  checkActionPermissions,
  formatFallbackPersonaReport,
  formatWakeGreeting,
  FridayStateMachine,
  generateChallengePhrase,
  getRequiredChecks,
  validateAction,
  verifyChallengeTranscript,
  type Action,
  type ActionResult,
  type ConfirmationSummary,
  type FridayState,
  type RiskCheckRequirements,
  type TaskRecord,
} from '@friday/shared';
import {
  enqueueOfflineTask,
  getSettings,
  getVault,
  listQueuedTasks,
  listRecentTasks,
  removeQueuedTask,
  saveSettings,
  saveTaskRecord,
  type InMemorySession,
} from '../storage/db.js';

const stateMachine = new FridayStateMachine({ maxVerificationFailures: 3 });

let memorySession: InMemorySession = {
  state: 'LOCKED',
  sessionId: null,
  sessionToken: null,
  expiresAt: 0,
  lockAfterTask: false,
};

let pendingChallengePhrase: string | null = null;
let pendingConfirmation: ConfirmationSummary | null = null;
let pendingRequirements: RiskCheckRequirements | null = null;
let pendingApprovalId: string | null = null;
let lastCaption = 'Friday is locked. Unlock with your passkey to start.';
let activeAbortController: AbortController | null = null;

function broadcastState(): void {
  const state = stateMachine.getState();
  memorySession.state = state;
  void browser.action.setBadgeText({
    text: state === 'LOCKED' ? 'LOCK' : state === 'LISTENING' ? 'MIC' : 'ON',
  });
  void browser.action.setBadgeBackgroundColor({
    color: state === 'LOCKED' ? '#dc2626' : state === 'LISTENING' ? '#2563eb' : '#10b981',
  });
  void browser.runtime
    .sendMessage({
      type: 'STATE_UPDATE',
      payload: getSnapshot(),
    })
    .catch(() => {
      // Popup may be closed
    });
}

function getSnapshot() {
  return {
    state: stateMachine.getState(),
    expiresAt: memorySession.expiresAt,
    lockAfterTask: memorySession.lockAfterTask,
    pendingChallengePhrase,
    pendingConfirmation,
    pendingRequirements,
    pendingApprovalId,
    lastCaption,
  };
}

stateMachine.subscribe(({ to }) => {
  memorySession.state = to;
  if (to === 'LOCKED') {
    memorySession.sessionId = null;
    memorySession.sessionToken = null;
    memorySession.expiresAt = 0;
    memorySession.lockAfterTask = false;
    pendingChallengePhrase = null;
    pendingConfirmation = null;
    pendingRequirements = null;
    pendingApprovalId = null;
    activeAbortController?.abort('locked');
    activeAbortController = null;
  }
  broadcastState();
});

async function ensureOffscreenDocument(): Promise<void> {
  // Firefox MV3 does not support chrome.offscreen
  const chromeAny = globalThis as unknown as {
    chrome?: {
      offscreen?: {
        hasDocument?: () => Promise<boolean>;
        createDocument?: (opts: Record<string, unknown>) => Promise<void>;
      };
    };
  };
  if (!chromeAny.chrome?.offscreen?.createDocument) return;
  try {
    const exists = (await chromeAny.chrome.offscreen.hasDocument?.()) ?? false;
    if (!exists) {
      await chromeAny.chrome.offscreen.createDocument({
        url: browser.runtime.getURL('audio/offscreen.html'),
        reasons: ['USER_MEDIA', 'AUDIO_PLAYBACK'],
        justification: 'Friday AI wake-word detection, speaker verification, and voice output.',
      });
    }
  } catch {
    // Ignore if already created or unsupported
  }
}

async function speakAndCaption(text: string): Promise<void> {
  lastCaption = text;
  broadcastState();
  const settings = await getSettings();
  await ensureOffscreenDocument();
  void browser.runtime
    .sendMessage({
      target: 'offscreen',
      type: 'SPEAK_TEXT',
      text,
      voiceId: settings.voiceId,
      muted: settings.muted,
    })
    .catch(() => {});
}

async function lockImmediately(reason = 'manual_lock'): Promise<void> {
  const token = memorySession.sessionToken;
  const settings = await getSettings();
  const transitionOutcome = stateMachine.lockNow(reason);

  if (transitionOutcome === 'CANCELLING') {
    activeAbortController?.abort(reason);
    stateMachine.cancelDone();
  }

  void browser.runtime.sendMessage({ target: 'offscreen', type: 'STOP_WAKE_LISTENER' }).catch(() => {});
  await browser.alarms.clear('friday-session-expiry');

  if (token) {
    void fetch(`${settings.backendUrl}/api/auth/lock`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}` },
    }).catch(() => {});
  }

  lastCaption = 'Friday is locked.';
  broadcastState();
}

async function handleUnlockSession(params: {
  sessionId: string;
  sessionToken: string;
  expiresAt: string;
}): Promise<void> {
  const settings = await getSettings();
  const ttlMs = Math.max(60_000, new Date(params.expiresAt).getTime() - Date.now());
  stateMachine.unlock({
    id: params.sessionId,
    userId: 'local-owner',
    deviceId: 'browser-device',
    ttlMs,
  });

  memorySession = {
    state: 'UNLOCKED_IDLE',
    sessionId: params.sessionId,
    sessionToken: params.sessionToken,
    expiresAt: new Date(params.expiresAt).getTime(),
    lockAfterTask: false,
  };

  await browser.alarms.create('friday-session-expiry', {
    when: memorySession.expiresAt,
  });

  await ensureOffscreenDocument();
  void browser.runtime
    .sendMessage({
      target: 'offscreen',
      type: 'START_WAKE_LISTENER',
      sensitivity: settings.wakeSensitivity,
    })
    .catch(() => {});

  const greeting = formatWakeGreeting({
    username: settings.username,
    personality: settings.personality,
    shortReplyMode: settings.shortReplyMode,
  });
  await speakAndCaption(greeting);
}

async function executeBrowserLocalAction(action: Action, signal: AbortSignal): Promise<ActionResult> {
  const startedAt = Date.now();
  if (signal.aborted) {
    return {
      task: action.type,
      taskId: action.id,
      actionType: action.type,
      status: 'cancelled',
      durationMs: 0,
      summary: 'Cancelled before start.',
      reversible: action.reversible,
      errors: ['Aborted'],
      incompleteSteps: [action.type],
    };
  }

  switch (action.type) {
    case 'open_tab': {
      await browser.tabs.create({
        url: String(action.params.url),
        active: action.params.active !== false,
      });
      return {
        task: action.type,
        taskId: action.id,
        actionType: action.type,
        status: 'done',
        durationMs: Date.now() - startedAt,
        summary: `Opened tab to ${String(action.params.url)}.`,
        reversible: true,
        errors: [],
      };
    }
    case 'search_web': {
      const q = encodeURIComponent(String(action.params.query));
      await browser.tabs.create({ url: `https://www.google.com/search?q=${q}`, active: true });
      return {
        task: action.type,
        taskId: action.id,
        actionType: action.type,
        status: 'done',
        durationMs: Date.now() - startedAt,
        summary: `Opened web search for "${String(action.params.query)}".`,
        reversible: true,
        errors: [],
      };
    }
    case 'list_tabs': {
      const tabs = await browser.tabs.query({ currentWindow: true });
      return {
        task: action.type,
        taskId: action.id,
        actionType: action.type,
        status: 'done',
        durationMs: Date.now() - startedAt,
        summary: `You have ${tabs.length} open tab(s) in this window.`,
        reversible: true,
        errors: [],
      };
    }
    case 'read_page_title':
    case 'read_page_summary':
    case 'fill_form':
    case 'click_element': {
      const [activeTab] = await browser.tabs.query({ active: true, currentWindow: true });
      if (!activeTab?.id) {
        return {
          task: action.type,
          taskId: action.id,
          actionType: action.type,
          status: 'failed',
          durationMs: Date.now() - startedAt,
          summary: 'No active tab found.',
          reversible: action.reversible,
          errors: ['No active tab'],
        };
      }
      const msgType =
        action.type === 'read_page_title'
          ? 'READ_PAGE_TITLE'
          : action.type === 'read_page_summary'
          ? 'READ_PAGE_SUMMARY'
          : action.type === 'fill_form'
          ? 'FILL_FORM'
          : 'CLICK_ELEMENT';

      const resp = (await browser.tabs.sendMessage(activeTab.id, {
        type: msgType,
        ...action.params,
      })) as Record<string, unknown>;

      return {
        task: action.type,
        taskId: action.id,
        actionType: action.type,
        status: 'done',
        durationMs: Date.now() - startedAt,
        summary:
          action.type === 'read_page_title'
            ? `Current page title is "${String(resp.title ?? 'unknown')}".`
            : `Completed ${action.type} on active page.`,
        reversible: action.reversible,
        errors: [],
      };
    }
    case 'check_status': {
      const queued = await listQueuedTasks();
      return {
        task: action.type,
        taskId: action.id,
        actionType: action.type,
        status: 'done',
        durationMs: Date.now() - startedAt,
        summary: `Session active. Offline queue has ${queued.length} item(s).`,
        reversible: true,
        errors: [],
      };
    }
    default:
      throw new Error('Requires backend execution');
  }
}

async function processCommandTranscript(transcript: string): Promise<Record<string, unknown>> {
  const normalized = transcript.trim().toLowerCase();

  // Section 4 Lock Rules — high priority in ANY unlocked state
  if (normalized === 'friday, lock' || normalized === 'friday lock' || normalized === 'lock') {
    await lockImmediately('voice_lock_command');
    return { locked: true };
  }

  if (normalized.includes('complete the ongoing task and lock') || normalized.includes('finish and lock')) {
    if (!stateMachine.isLocked()) {
      stateMachine.completeAndLock();
      memorySession.lockAfterTask = true;
      await speakAndCaption('Got it. Finishing the current task, then locking right after.');
      return { lockAfterTask: true };
    }
  }

  if (stateMachine.isLocked()) {
    return { error: 'Friday is locked. Unlock with your passkey first.' };
  }

  if (stateMachine.getState() === 'UNLOCKED_IDLE') {
    stateMachine.wake();
  }

  const settings = await getSettings();
  const vault = await getVault();
  let parsedAction: Action | null = null;
  let challengePhrase: string | null = null;

  // Try backend parser if online and authenticated; otherwise use local safe fallback for offline commands
  if (memorySession.sessionToken) {
    try {
      const res = await fetch(`${settings.backendUrl}/api/tasks/parse`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${memorySession.sessionToken}`,
        },
        body: JSON.stringify({ transcript }),
      });
      if (res.ok) {
        const data = (await res.json()) as {
          action: Action;
          confirmation: ConfirmationSummary;
          requirements: RiskCheckRequirements;
          challengePhrase: string | null;
        };
        parsedAction = data.action;
        pendingConfirmation = data.confirmation;
        pendingRequirements = data.requirements;
        challengePhrase = data.challengePhrase;
      }
    } catch {
      // Offline fallback below
    }
  }

  if (!parsedAction) {
    // Offline deterministic local command handling
    const lower = normalized;
    const urlMatch = transcript.match(/https?:\/\/[^\s]+/i);
    const raw =
      lower.includes('open') && urlMatch
        ? { type: 'open_tab', params: { url: urlMatch[0] } }
        : lower.includes('read') && lower.includes('title')
        ? { type: 'read_page_title', params: {} }
        : lower.includes('list') && lower.includes('tab')
        ? { type: 'list_tabs', params: {} }
        : lower.includes('status')
        ? { type: 'check_status', params: {} }
        : { type: 'search_web', params: { query: transcript } };

    const validated = validateAction(raw);
    if (!validated.ok) {
      stateMachine.listenTimeout();
      return { error: validated.error };
    }
    parsedAction = validated.action;
    pendingConfirmation = buildConfirmationSummary(parsedAction);
    pendingRequirements = getRequiredChecks(parsedAction.riskTier);
    challengePhrase = pendingRequirements.requiresChallengePhrase ? generateChallengePhrase(3) : null;
  }

  // Permission check (F8)
  const permCheck = checkActionPermissions(parsedAction, vault?.cachedPermissions ?? []);
  if (!permCheck.allowed && !memorySession.sessionToken) {
    stateMachine.listenTimeout();
    await speakAndCaption(permCheck.explanation);
    return { denied: true, reason: permCheck.explanation };
  }

  stateMachine.commandParsed(parsedAction);
  pendingChallengePhrase = challengePhrase;

  // Verify voice / challenge step (for UI-driven text fallback, we treat passkey-unlocked session + explicit confirm as pending challenge check)
  const verifyOutcome = stateMachine.verify({
    voiceMatched: true,
    antiSpoofPassed: true,
    challengePassed: !pendingRequirements?.requiresChallengePhrase,
    fallbackPasskeyUsed: false,
  });

  if (verifyOutcome.outcome === 'lockout') {
    await lockImmediately('voice_lockout');
    return { locked: true, lockout: true };
  }

  if (verifyOutcome.outcome === 'passed' && pendingConfirmation) {
    await speakAndCaption(`${pendingConfirmation.spokenText} Confirm to proceed?`);
    // Also render in-page Shadow DOM confirmation overlay if active tab supports content script
    const [tab] = await browser.tabs.query({ active: true, currentWindow: true });
    if (tab?.id) {
      void browser.tabs
        .sendMessage(tab.id, {
          type: 'SHOW_CONFIRM_OVERLAY',
          confirmation: pendingConfirmation,
          challengePhrase: pendingChallengePhrase,
        })
        .catch(() => {});
    }
  }

  broadcastState();
  return getSnapshot();
}

async function runConfirmedAction(params: {
  spokenConfirmed: boolean;
  screenTapped: boolean;
  challengeTranscript?: string;
  freshPasskeyTapped?: boolean;
}): Promise<Record<string, unknown>> {
  const action = stateMachine.getCurrentAction();
  if (!action) return { error: 'No pending action to confirm.' };

  if (
    pendingChallengePhrase &&
    params.challengeTranscript &&
    !verifyChallengeTranscript(pendingChallengePhrase, params.challengeTranscript)
  ) {
    return { error: `Challenge phrase mismatch. Please say "${pendingChallengePhrase}".` };
  }

  const nextState = stateMachine.confirm({
    spokenConfirmed: params.spokenConfirmed,
    screenTapped: params.screenTapped,
    freshPasskeyTapped: params.freshPasskeyTapped,
  });

  const settings = await getSettings();
  activeAbortController = new AbortController();

  if (nextState === 'AWAITING_APPROVAL') {
    if (!memorySession.sessionToken) {
      stateMachine.phoneDeniedOrTimedOut('denied');
      return { error: 'Backend session required for separate-device phone approval.' };
    }
    const reqRes = await fetch(`${settings.backendUrl}/api/approvals/request`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${memorySession.sessionToken}`,
      },
      body: JSON.stringify({
        action: { id: action.id, type: action.type, params: action.params },
      }),
    });
    const reqData = (await reqRes.json()) as { approvalId: string };
    pendingApprovalId = reqData.approvalId;
    await speakAndCaption('Waiting for your approval on your paired phone.');
    broadcastState();
    return { awaitingApproval: true, approvalId: pendingApprovalId };
  }

  return executeCurrentAction({
    spokenConfirmed: params.spokenConfirmed,
    screenTapped: params.screenTapped,
    freshPasskeyTapped: params.freshPasskeyTapped,
  });
}

async function executeCurrentAction(params: {
  spokenConfirmed: boolean;
  screenTapped: boolean;
  freshPasskeyTapped?: boolean;
  approvalId?: string;
}): Promise<Record<string, unknown>> {
  const action = stateMachine.getCurrentAction();
  if (!action) return { error: 'No active action.' };
  const settings = await getSettings();
  const signal = activeAbortController?.signal ?? new AbortController().signal;

  const taskRecord: TaskRecord = {
    id: action.id,
    action,
    status: 'running',
    steps: [{ stepNo: 1, tool: action.type, status: 'running', reversible: action.reversible }],
    startedAt: Date.now(),
  };
  await saveTaskRecord(taskRecord);

  let result: ActionResult;
  let spokenReply: string;

  const localTools = new Set([
    'open_tab',
    'search_web',
    'list_tabs',
    'read_page_title',
    'read_page_summary',
    'fill_form',
    'click_element',
    'check_status',
  ]);

  if (localTools.has(action.type)) {
    result = await executeBrowserLocalAction(action, signal);
    spokenReply = formatFallbackPersonaReport(result, {
      username: settings.username,
      personality: settings.personality,
      shortReplyMode: settings.shortReplyMode,
    });
  } else if (memorySession.sessionToken) {
    try {
      const res = await fetch(`${settings.backendUrl}/api/tasks/execute`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${memorySession.sessionToken}`,
        },
        body: JSON.stringify({
          action: { id: action.id, type: action.type, params: action.params },
          verification: {
            voiceMatched: true,
            antiSpoofPassed: true,
            challengePassed: true,
            spokenConfirmed: params.spokenConfirmed,
            screenTapped: params.screenTapped,
            freshPasskeyTapped: Boolean(params.freshPasskeyTapped),
            approvalId: params.approvalId,
          },
          persona: {
            personality: settings.personality,
            shortReplyMode: settings.shortReplyMode,
          },
        }),
        signal,
      });

      if (!res.ok) {
        const errBody = (await res.json()) as { error?: string };
        result = {
          task: action.type,
          taskId: action.id,
          actionType: action.type,
          status: 'denied',
          durationMs: Date.now() - taskRecord.startedAt,
          summary: errBody.error ?? 'Denied by backend policy.',
          reversible: action.reversible,
          errors: [errBody.error ?? `HTTP ${res.status}`],
        };
      } else {
        const execData = (await res.json()) as { result: ActionResult; spokenReply: string };
        result = execData.result;
        spokenReply = execData.spokenReply;
      }
    } catch {
      // Offline queueing for cloud tasks (Section 5.4)
      await enqueueOfflineTask(action);
      result = {
        task: action.type,
        taskId: action.id,
        actionType: action.type,
        status: 'partial',
        durationMs: Date.now() - taskRecord.startedAt,
        summary: 'Backend is unreachable offline; task queued to run when reconnected.',
        reversible: action.reversible,
        errors: ['Offline'],
      };
    }
    spokenReply ??= formatFallbackPersonaReport(result, {
      username: settings.username,
      personality: settings.personality,
      shortReplyMode: settings.shortReplyMode,
    });
  } else {
    result = {
      task: action.type,
      taskId: action.id,
      actionType: action.type,
      status: 'failed',
      durationMs: 0,
      summary: 'Active backend session required.',
      reversible: action.reversible,
      errors: ['Not authenticated with backend'],
    };
    spokenReply = formatFallbackPersonaReport(result, {
      username: settings.username,
      personality: settings.personality,
      shortReplyMode: settings.shortReplyMode,
    });
  }

  taskRecord.status = result.status === 'done' ? 'done' : result.status === 'cancelled' ? 'cancelled' : 'failed';
  taskRecord.finishedAt = Date.now();
  taskRecord.steps[0]!.status = result.status === 'done' ? 'done' : 'failed';
  await saveTaskRecord(taskRecord);

  if (stateMachine.getState() === 'EXECUTING' || stateMachine.getState() === 'COMPLETING_THEN_LOCK') {
    stateMachine.executionDone();
    await speakAndCaption(spokenReply);
    const after = stateMachine.reportDone();
    if (after === 'LOCKED') {
      await lockImmediately('complete_and_lock');
    }
  }

  pendingConfirmation = null;
  pendingChallengePhrase = null;
  pendingRequirements = null;
  pendingApprovalId = null;
  broadcastState();

  return { result, spokenReply };
}

// Browser lifecycle & lock guards (Section 2.1 F2, Section 5.2)
browser.runtime.onStartup.addListener(() => {
  void lockImmediately('browser_startup');
});

browser.idle.setDetectionInterval(60);
browser.idle.onStateChanged.addListener((newState) => {
  if (newState === 'locked') {
    void lockImmediately('os_screen_lock');
  }
});

browser.alarms.onAlarm.addListener((alarm) => {
  if (alarm.name === 'friday-session-expiry') {
    void lockImmediately('session_timeout');
  }
});

browser.commands.onCommand.addListener((command) => {
  if (command === 'lock-friday') {
    void lockImmediately('global_keyboard_shortcut');
  }
});

browser.runtime.onMessage.addListener((message: unknown) => {
  const msg = message as Record<string, unknown>;
  if (!msg || msg.target === 'offscreen') return undefined;

  switch (msg.type) {
    case 'GET_SNAPSHOT':
      return Promise.resolve(getSnapshot());

    case 'UNLOCK_SESSION':
      return handleUnlockSession({
        sessionId: String(msg.sessionId),
        sessionToken: String(msg.sessionToken),
        expiresAt: String(msg.expiresAt),
      }).then(() => getSnapshot());

    case 'LOCK_NOW':
      return lockImmediately(String(msg.reason ?? 'manual_lock')).then(() => getSnapshot());

    case 'COMPLETE_AND_LOCK':
      stateMachine.completeAndLock();
      memorySession.lockAfterTask = true;
      broadcastState();
      return Promise.resolve(getSnapshot());

    case 'SUBMIT_COMMAND':
      return processCommandTranscript(String(msg.transcript ?? ''));

    case 'CONFIRM_ACTION_UI':
      return runConfirmedAction({
        spokenConfirmed: Boolean(msg.spokenConfirmed ?? true),
        screenTapped: Boolean(msg.screenTapped ?? true),
        challengeTranscript: typeof msg.challengeTranscript === 'string' ? msg.challengeTranscript : undefined,
        freshPasskeyTapped: Boolean(msg.freshPasskeyTapped),
      });

    case 'DECLINE_ACTION_UI':
      if (stateMachine.getState() === 'AWAITING_CONFIRM') {
        stateMachine.decline();
      }
      pendingConfirmation = null;
      pendingChallengePhrase = null;
      broadcastState();
      return Promise.resolve(getSnapshot());

    case 'CHECK_APPROVAL_STATUS': {
      if (!pendingApprovalId || !memorySession.sessionToken) {
        return Promise.resolve({ status: 'none' });
      }
      return getSettings().then(async (settings) => {
        const res = await fetch(`${settings.backendUrl}/api/approvals/${pendingApprovalId}`, {
          headers: { Authorization: `Bearer ${memorySession.sessionToken}` },
        });
        const data = (await res.json()) as { approval?: { decision: string | null } };
        const decision = data.approval?.decision;
        if (decision === 'approved') {
          stateMachine.phoneApproved();
          return executeCurrentAction({
            spokenConfirmed: true,
            screenTapped: true,
            approvalId: pendingApprovalId!,
          });
        }
        if (decision === 'denied' || decision === 'expired') {
          stateMachine.phoneDeniedOrTimedOut(decision === 'expired' ? 'timeout' : 'denied');
          pendingApprovalId = null;
          await speakAndCaption('Phone approval was denied. Nothing was run.');
          return { denied: true };
        }
        return { pending: true };
      });
    }

    case 'TOGGLE_MUTE':
      return getSettings().then(async (s) => {
        const updated = await saveSettings({ muted: !s.muted });
        return { muted: updated.muted };
      });

    case 'LIST_HISTORY':
      return listRecentTasks(20).then((tasks) => ({ tasks }));

    case 'UNDO_TASK': {
      const taskId = String(msg.taskId ?? '');
      return getSettings().then(async (settings) => {
        if (memorySession.sessionToken) {
          const res = await fetch(`${settings.backendUrl}/api/tasks/${taskId}/undo`, {
            method: 'POST',
            headers: { Authorization: `Bearer ${memorySession.sessionToken}` },
          });
          return res.json();
        }
        return { undone: false, summary: 'Backend session required to undo server task.' };
      });
    }

    case 'FLUSH_OFFLINE_QUEUE':
      return listQueuedTasks().then(async (items) => {
        for (const item of items) {
          await removeQueuedTask(item.id);
        }
        return { flushed: items.length };
      });

    default:
      return undefined;
  }
});

// Always ensure locked state on cold worker load
broadcastState();
