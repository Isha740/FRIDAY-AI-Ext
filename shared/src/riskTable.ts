import type { RiskCheckRequirements, RiskTier } from './types.js';

interface RiskMetadata {
  tier: RiskTier;
  reversible: boolean;
  description: string;
}

/**
 * Section 7: The risk tier is decided by a static table in code,
 * keyed by action type, NEVER by the LLM.
 * Unknown actions fail closed to 'critical'.
 */
export const RISK_TABLE: Readonly<Record<string, RiskMetadata>> = Object.freeze({
  // Low risk: read-only / benign navigation
  open_tab: { tier: 'low', reversible: true, description: 'Open a browser tab' },
  search_web: { tier: 'low', reversible: true, description: 'Perform a web search' },
  read_page_title: { tier: 'low', reversible: true, description: 'Read the active tab title' },
  read_page_summary: { tier: 'low', reversible: true, description: 'Read and summarize active tab content' },
  list_tabs: { tier: 'low', reversible: true, description: 'List open browser tabs' },
  check_status: { tier: 'low', reversible: true, description: 'Check Friday status and session health' },

  // Medium risk: mutates local browser / drafts / downloads
  fill_form: { tier: 'medium', reversible: true, description: 'Fill fields in a web form' },
  click_element: { tier: 'medium', reversible: false, description: 'Click an interactive page element' },
  download_file: { tier: 'medium', reversible: true, description: 'Download a file' },
  draft_email: { tier: 'medium', reversible: true, description: 'Create an email draft' },
  list_local_files: { tier: 'medium', reversible: true, description: 'List files in an allowed local directory' },

  // High risk: external communication, destructive file ops, payments, settings
  send_email: { tier: 'high', reversible: false, description: 'Send an email' },
  delete_file: { tier: 'high', reversible: false, description: 'Delete a file' },
  move_file: { tier: 'high', reversible: true, description: 'Move or rename a file' },
  write_local_file: { tier: 'high', reversible: true, description: 'Write a local file via native host' },
  make_payment: { tier: 'high', reversible: false, description: 'Authorize a financial payment' },
  change_settings: { tier: 'high', reversible: true, description: 'Modify assistant preferences' },

  // Critical risk: security, accounts, data export, device/voice identity
  change_security_settings: { tier: 'critical', reversible: true, description: 'Modify security or lockout settings' },
  add_account: { tier: 'critical', reversible: true, description: 'Connect a new OAuth account' },
  export_data: { tier: 'critical', reversible: false, description: 'Export user history and audit data' },
  revoke_device: { tier: 'critical', reversible: false, description: 'Revoke a bound browser or phone device' },
  re_enroll_voice: { tier: 'critical', reversible: false, description: 'Replace enrolled speaker voiceprint' },
});

export function getRiskTier(actionType: string): RiskTier {
  return RISK_TABLE[actionType]?.tier ?? 'critical';
}

export function isActionReversible(actionType: string): boolean {
  return RISK_TABLE[actionType]?.reversible ?? false;
}

export function getRequiredChecks(tier: RiskTier): RiskCheckRequirements {
  switch (tier) {
    case 'low':
      return {
        tier,
        requiresUnlockedSession: true,
        requiresVoiceMatchOnWake: true,
        requiresChallengePhrase: false,
        requiresSpokenAndScreenConfirm: false,
        requiresPhoneApproval: false,
        requiresFreshPasskeyTap: false,
      };
    case 'medium':
      return {
        tier,
        requiresUnlockedSession: true,
        requiresVoiceMatchOnWake: true,
        requiresChallengePhrase: true,
        requiresSpokenAndScreenConfirm: true,
        requiresPhoneApproval: false,
        requiresFreshPasskeyTap: false,
      };
    case 'high':
      return {
        tier,
        requiresUnlockedSession: true,
        requiresVoiceMatchOnWake: true,
        requiresChallengePhrase: true,
        requiresSpokenAndScreenConfirm: true,
        requiresPhoneApproval: true,
        requiresFreshPasskeyTap: false,
      };
    case 'critical':
      return {
        tier,
        requiresUnlockedSession: true,
        requiresVoiceMatchOnWake: true,
        requiresChallengePhrase: true,
        requiresSpokenAndScreenConfirm: true,
        requiresPhoneApproval: true,
        requiresFreshPasskeyTap: true,
      };
  }
}
