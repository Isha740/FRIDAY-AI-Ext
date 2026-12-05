import type { Action, ConfirmationSummary } from './types.js';

function stringifyParam(val: unknown): string {
  if (Array.isArray(val)) return val.join(', ');
  if (typeof val === 'object' && val !== null) return JSON.stringify(val);
  return String(val ?? '');
}

/**
 * Section 8.2: Confirmation text is ALWAYS generated from the structured Action fields,
 * NEVER from LLM prose.
 */
export function buildConfirmationSummary(action: Action): ConfirmationSummary {
  const p = action.params;
  const fields: Array<{ label: string; value: string }> = [];
  let headline = `Action: ${action.type}`;
  let spokenText = `Please confirm ${action.type.replaceAll('_', ' ')}.`;

  switch (action.type) {
    case 'open_tab':
      headline = `Open browser tab`;
      fields.push({ label: 'URL', value: stringifyParam(p.url) });
      spokenText = `Open a new tab to ${stringifyParam(p.url)}.`;
      break;
    case 'search_web':
      headline = `Search the web`;
      fields.push({ label: 'Query', value: stringifyParam(p.query) });
      spokenText = `Search the web for "${stringifyParam(p.query)}".`;
      break;
    case 'read_page_title':
      headline = `Read current page title`;
      spokenText = `Read the title of your current browser tab.`;
      break;
    case 'read_page_summary':
      headline = `Read current page content`;
      spokenText = `Read and summarize the active page content as untrusted data.`;
      break;
    case 'list_tabs':
      headline = `List open browser tabs`;
      spokenText = `List your currently open browser tabs.`;
      break;
    case 'check_status':
      headline = `Check Friday status`;
      spokenText = `Check session and system health status.`;
      break;
    case 'fill_form':
      headline = `Fill web form`;
      fields.push({ label: 'Form selector', value: stringifyParam(p.selector) });
      fields.push({ label: 'Fields', value: stringifyParam(p.fields) });
      fields.push({ label: 'Auto-submit', value: stringifyParam(p.submit ?? false) });
      spokenText = `Fill form ${stringifyParam(p.selector)} with ${Object.keys((p.fields as Record<string, unknown>) ?? {}).length} field(s).`;
      break;
    case 'click_element':
      headline = `Click page element`;
      fields.push({ label: 'Selector', value: stringifyParam(p.selector) });
      spokenText = `Click the element matching ${stringifyParam(p.selector)}.`;
      break;
    case 'download_file':
      headline = `Download file`;
      fields.push({ label: 'URL', value: stringifyParam(p.url) });
      if (p.filename) fields.push({ label: 'Save as', value: stringifyParam(p.filename) });
      spokenText = `Download file from ${stringifyParam(p.url)}.`;
      break;
    case 'draft_email':
      headline = `Create email draft`;
      fields.push({ label: 'Provider', value: stringifyParam(p.provider ?? 'google') });
      fields.push({ label: 'To', value: stringifyParam(p.to) });
      fields.push({ label: 'Subject', value: stringifyParam(p.subject) });
      fields.push({ label: 'Body preview', value: stringifyParam(p.body).slice(0, 140) });
      spokenText = `Draft an email to ${stringifyParam(p.to)} with subject "${stringifyParam(p.subject)}".`;
      break;
    case 'send_email':
      headline = `Send email`;
      fields.push({ label: 'Provider', value: stringifyParam(p.provider ?? 'google') });
      fields.push({ label: 'To', value: stringifyParam(p.to) });
      if (Array.isArray(p.cc) && p.cc.length > 0) fields.push({ label: 'CC', value: stringifyParam(p.cc) });
      fields.push({ label: 'Subject', value: stringifyParam(p.subject) });
      fields.push({ label: 'Body preview', value: stringifyParam(p.body).slice(0, 140) });
      spokenText = `Send an email to ${stringifyParam(p.to)} with subject "${stringifyParam(p.subject)}".`;
      break;
    case 'delete_file':
      headline = `Delete file permanently`;
      fields.push({ label: 'Location', value: stringifyParam(p.location) });
      fields.push({ label: 'Target', value: stringifyParam(p.fileIdOrPath) });
      spokenText = `Delete ${stringifyParam(p.fileIdOrPath)} from ${stringifyParam(p.location)}.`;
      break;
    case 'move_file':
      headline = `Move file`;
      fields.push({ label: 'Location', value: stringifyParam(p.location) });
      fields.push({ label: 'From', value: stringifyParam(p.source) });
      fields.push({ label: 'To', value: stringifyParam(p.destination) });
      spokenText = `Move ${stringifyParam(p.source)} to ${stringifyParam(p.destination)} in ${stringifyParam(p.location)}.`;
      break;
    case 'list_local_files':
      headline = `List local files`;
      fields.push({ label: 'Directory', value: stringifyParam(p.directory) });
      spokenText = `List local files inside ${stringifyParam(p.directory)}.`;
      break;
    case 'write_local_file':
      headline = `Write local file`;
      fields.push({ label: 'Path', value: stringifyParam(p.path) });
      fields.push({ label: 'Bytes', value: String(stringifyParam(p.content).length) });
      spokenText = `Write ${stringifyParam(p.content).length} characters to ${stringifyParam(p.path)}.`;
      break;
    case 'make_payment':
      headline = `Authorize payment`;
      fields.push({ label: 'Merchant', value: stringifyParam(p.merchant) });
      fields.push({ label: 'Amount', value: `${stringifyParam(p.amount)} ${stringifyParam(p.currency)}` });
      if (p.memo) fields.push({ label: 'Memo', value: stringifyParam(p.memo) });
      spokenText = `Send a payment of ${stringifyParam(p.amount)} ${stringifyParam(p.currency)} to ${stringifyParam(p.merchant)}.`;
      break;
    case 'change_settings':
      headline = `Change assistant setting`;
      fields.push({ label: 'Setting', value: stringifyParam(p.setting) });
      fields.push({ label: 'New value', value: stringifyParam(p.value) });
      spokenText = `Change ${stringifyParam(p.setting)} to ${stringifyParam(p.value)}.`;
      break;
    case 'change_security_settings':
      headline = `Change security setting`;
      fields.push({ label: 'Setting', value: stringifyParam(p.setting) });
      fields.push({ label: 'New value', value: stringifyParam(p.value) });
      spokenText = `Change security setting ${stringifyParam(p.setting)} to ${stringifyParam(p.value)}.`;
      break;
    case 'add_account':
      headline = `Connect OAuth account`;
      fields.push({ label: 'Provider', value: stringifyParam(p.provider) });
      fields.push({ label: 'Scopes', value: stringifyParam(p.scopes) });
      spokenText = `Connect your ${stringifyParam(p.provider)} account.`;
      break;
    case 'export_data':
      headline = `Export Friday AI data`;
      fields.push({ label: 'Format', value: stringifyParam(p.format) });
      fields.push({ label: 'Include audit log', value: stringifyParam(p.includeAuditLog ?? true) });
      spokenText = `Export your data in ${stringifyParam(p.format)} format.`;
      break;
    case 'revoke_device':
      headline = `Revoke device binding`;
      fields.push({ label: 'Device ID', value: stringifyParam(p.deviceId) });
      spokenText = `Revoke bound device ${stringifyParam(p.deviceId)}.`;
      break;
    case 're_enroll_voice':
      headline = `Re-enroll speaker voiceprint`;
      spokenText = `Replace your enrolled speaker voiceprint.`;
      break;
    default:
      for (const [k, v] of Object.entries(p)) {
        fields.push({ label: k, value: stringifyParam(v) });
      }
      break;
  }

  return {
    actionId: action.id,
    actionType: action.type,
    riskTier: action.riskTier,
    headline,
    spokenText,
    fields,
    reversible: action.reversible,
  };
}
