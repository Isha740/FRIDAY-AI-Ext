export type FridayState =
  | 'LOCKED'
  | 'UNLOCKED_IDLE'
  | 'LISTENING'
  | 'VERIFYING'
  | 'AWAITING_CONFIRM'
  | 'AWAITING_APPROVAL'
  | 'EXECUTING'
  | 'COMPLETING_THEN_LOCK'
  | 'CANCELLING'
  | 'REPORTING';

export type RiskTier = 'low' | 'medium' | 'high' | 'critical';

export type PersonalityStyle = 'playful' | 'balanced' | 'professional';

export type BrowserTarget = 'chrome' | 'edge' | 'brave' | 'opera' | 'firefox';

export type OAuthProvider = 'google' | 'microsoft';

export type AIProviderName = 'gemini' | 'openai' | 'anthropic' | 'mock';

export interface Session {
  id: string;
  userId: string;
  deviceId: string;
  state: FridayState;
  expiresAt: number;
  lockAfterTask: boolean;
  abort: AbortController;
}

export interface Action {
  id: string;
  type: string;
  params: Record<string, unknown>;
  riskTier: RiskTier;
  reversible: boolean;
}

export type StepStatus = 'pending' | 'running' | 'done' | 'failed' | 'rolled_back' | 'skipped';

export interface Step {
  stepNo: number;
  tool: string;
  status: StepStatus;
  reversible: boolean;
  result?: Record<string, unknown>;
  error?: string;
}

export interface TaskRecord {
  id: string;
  action: Action;
  status: 'pending' | 'running' | 'done' | 'failed' | 'cancelled';
  steps: Step[];
  startedAt: number;
  finishedAt?: number;
  error?: string;
}

export interface ActionResult {
  task: string;
  taskId: string;
  actionType: string;
  status: 'done' | 'failed' | 'cancelled' | 'denied' | 'partial';
  durationMs: number;
  summary: string;
  reversible: boolean;
  errors: string[];
  incompleteSteps?: string[];
}

export interface PermissionGrant {
  actionType: string;
  allowed: boolean;
  grantedAt: number;
  source?: string;
}

export interface RiskCheckRequirements {
  tier: RiskTier;
  requiresUnlockedSession: boolean;
  requiresVoiceMatchOnWake: boolean;
  requiresChallengePhrase: boolean;
  requiresSpokenAndScreenConfirm: boolean;
  requiresPhoneApproval: boolean;
  requiresFreshPasskeyTap: boolean;
}

export interface ConfirmationSummary {
  actionId: string;
  actionType: string;
  riskTier: RiskTier;
  headline: string;
  spokenText: string;
  fields: Array<{ label: string; value: string }>;
  reversible: boolean;
}

export interface AuditLogEntry {
  id: string;
  userId: string;
  event: string;
  details: Record<string, unknown>;
  createdAt: string;
  prevHash: string;
  hash: string;
}

export interface PhoneApprovalRequest {
  id: string;
  taskId: string;
  userId: string;
  deviceId: string;
  action: Action;
  confirmation: ConfirmationSummary;
  challenge: string;
  requestedAt: string;
  expiresAt: string;
  decision?: 'approved' | 'denied' | 'expired';
  decidedAt?: string;
}

export interface UserSettings {
  username: string;
  personality: PersonalityStyle;
  shortReplyMode: boolean;
  voiceId: string;
  sessionLengthMinutes: number;
  wakeSensitivity: number;
  muted: boolean;
  backendUrl: string;
}
