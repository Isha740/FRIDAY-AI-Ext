import type { Action, PermissionGrant } from './types.js';

export const OAUTH_SCOPE_TO_ACTIONS: Readonly<Record<string, string[]>> = Object.freeze({
  'https://www.googleapis.com/auth/gmail.compose': ['draft_email'],
  'https://www.googleapis.com/auth/gmail.send': ['send_email'],
  'https://www.googleapis.com/auth/drive.file': ['move_file', 'delete_file'],
  'Mail.ReadWrite': ['draft_email'],
  'Mail.Send': ['send_email'],
  'Files.ReadWrite': ['move_file', 'delete_file'],
});

export const BUILTIN_LOCAL_ACTIONS: ReadonlySet<string> = new Set([
  'open_tab',
  'search_web',
  'read_page_title',
  'read_page_summary',
  'list_tabs',
  'check_status',
  'change_settings',
  'change_security_settings',
  'export_data',
  'revoke_device',
  're_enroll_voice',
  'add_account',
]);

export interface PermissionCheckResult {
  allowed: boolean;
  missingAction: string | null;
  availableCapabilities: string[];
  explanation: string;
}

/**
 * Section 2.1 F8 & Section 10:
 * Checks granted permissions before execution. If outside granted permissions,
 * Friday explains why and lists what she can currently do.
 */
export function checkActionPermissions(
  action: Action,
  grantedPermissions: PermissionGrant[]
): PermissionCheckResult {
  const grantedSet = new Set(
    grantedPermissions.filter((p) => p.allowed).map((p) => p.actionType)
  );

  // Built-in local browser/system capabilities are allowed if explicitly enabled OR always-available safe core
  const availableCapabilities = Array.from(
    new Set([...BUILTIN_LOCAL_ACTIONS, ...grantedSet])
  ).sort();

  if (BUILTIN_LOCAL_ACTIONS.has(action.type) || grantedSet.has(action.type)) {
    return {
      allowed: true,
      missingAction: null,
      availableCapabilities,
      explanation: `Permission granted for ${action.type}.`,
    };
  }

  return {
    allowed: false,
    missingAction: action.type,
    availableCapabilities,
    explanation: `I don't have permission for "${action.type}" yet. With current access, I can: ${availableCapabilities.join(', ')}.`,
  };
}

export function mapOAuthScopesToActionTypes(scopes: string[]): string[] {
  const mapped = new Set<string>();
  for (const scope of scopes) {
    const actions = OAUTH_SCOPE_TO_ACTIONS[scope];
    if (actions) {
      for (const a of actions) mapped.add(a);
    }
  }
  return Array.from(mapped);
}
