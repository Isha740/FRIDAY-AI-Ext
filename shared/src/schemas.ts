import { z } from 'zod';
import type { Action, RiskTier } from './types.js';
import { getRiskTier, isActionReversible } from './riskTable.js';

export const ActionParamSchemas = {
  open_tab: z.object({
    url: z.string().url(),
    active: z.boolean().optional().default(true),
  }),
  search_web: z.object({
    query: z.string().min(1).max(400),
  }),
  read_page_title: z.object({
    tabId: z.number().int().optional(),
  }),
  read_page_summary: z.object({
    tabId: z.number().int().optional(),
    maxChars: z.number().int().min(100).max(8000).optional().default(2000),
  }),
  list_tabs: z.object({}),
  check_status: z.object({}),
  fill_form: z.object({
    selector: z.string().min(1).max(300),
    fields: z.record(z.string(), z.string().max(2000)),
    submit: z.boolean().optional().default(false),
  }),
  click_element: z.object({
    selector: z.string().min(1).max(300),
  }),
  download_file: z.object({
    url: z.string().url(),
    filename: z.string().min(1).max(200).optional(),
  }),
  draft_email: z.object({
    provider: z.enum(['google', 'microsoft']).optional().default('google'),
    to: z.array(z.string().email()).min(1).max(20),
    subject: z.string().min(1).max(250),
    body: z.string().min(1).max(20000),
  }),
  send_email: z.object({
    provider: z.enum(['google', 'microsoft']).optional().default('google'),
    to: z.array(z.string().email()).min(1).max(20),
    cc: z.array(z.string().email()).max(20).optional().default([]),
    subject: z.string().min(1).max(250),
    body: z.string().min(1).max(20000),
  }),
  delete_file: z.object({
    location: z.enum(['drive', 'onedrive', 'local']),
    fileIdOrPath: z.string().min(1).max(500),
  }),
  move_file: z.object({
    location: z.enum(['drive', 'onedrive', 'local']),
    source: z.string().min(1).max(500),
    destination: z.string().min(1).max(500),
  }),
  list_local_files: z.object({
    directory: z.string().min(1).max(500),
  }),
  write_local_file: z.object({
    path: z.string().min(1).max(500),
    content: z.string().max(100000),
  }),
  make_payment: z.object({
    merchant: z.string().min(1).max(200),
    amount: z.number().positive(),
    currency: z.string().length(3),
    memo: z.string().max(300).optional(),
  }),
  change_settings: z.object({
    setting: z.enum(['personality', 'shortReplyMode', 'voiceId', 'sessionLengthMinutes', 'wakeSensitivity']),
    value: z.union([z.string(), z.number(), z.boolean()]),
  }),
  change_security_settings: z.object({
    setting: z.enum(['sessionLengthMinutes', 'requirePasskeyOnCritical', 'lockoutThreshold']),
    value: z.union([z.number(), z.boolean()]),
  }),
  add_account: z.object({
    provider: z.enum(['google', 'microsoft']),
    scopes: z.array(z.string().min(1)).min(1),
  }),
  export_data: z.object({
    format: z.enum(['json', 'csv']),
    includeAuditLog: z.boolean().optional().default(true),
  }),
  revoke_device: z.object({
    deviceId: z.string().min(1).max(128),
  }),
  re_enroll_voice: z.object({
    reason: z.string().max(200).optional(),
  }),
} as const;

export type KnownActionType = keyof typeof ActionParamSchemas;

export const RawParsedIntentSchema = z.object({
  type: z.string().min(1).max(64),
  params: z.record(z.string(), z.unknown()).default({}),
});

export function validateAction(raw: {
  id?: string;
  type: string;
  params: Record<string, unknown>;
}): { ok: true; action: Action } | { ok: false; error: string } {
  const type = raw.type as KnownActionType;
  const schema = ActionParamSchemas[type];
  if (!schema) {
    return {
      ok: false,
      error: `Unsupported or unrecognized action type "${raw.type}".`,
    };
  }

  const parsed = schema.safeParse(raw.params ?? {});
  if (!parsed.success) {
    return {
      ok: false,
      error: `Invalid parameters for ${raw.type}: ${parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; ')}`,
    };
  }

  // Risk tier is ALWAYS resolved from static code table, never from LLM output.
  const riskTier: RiskTier = getRiskTier(type);
  const reversible = isActionReversible(type);

  return {
    ok: true,
    action: {
      id: raw.id ?? globalThis.crypto.randomUUID(),
      type,
      params: parsed.data as Record<string, unknown>,
      riskTier,
      reversible,
    },
  };
}
