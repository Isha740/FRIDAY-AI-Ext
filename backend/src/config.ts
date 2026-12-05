import 'dotenv/config';
import type { AIProviderName } from '@friday/shared';

export interface BackendConfig {
  nodeEnv: string;
  port: number;
  host: string;
  publicBaseUrl: string;
  phoneAppOrigin: string;
  extensionOrigin: string;
  rpId: string;
  rpName: string;
  expectedOrigins: string[];
  databaseUrl: string | null;
  redisUrl: string | null;
  masterEncryptionKey: string;
  jwtSigningSecret: string;
  sessionTtlMinutes: number;
  aiProvider: AIProviderName;
  geminiApiKey: string;
  geminiModel: string;
  openaiApiKey: string;
  openaiModel: string;
  anthropicApiKey: string;
  anthropicModel: string;
  googleClientId: string;
  googleClientSecret: string;
  googleRedirectUri: string;
  microsoftClientId: string;
  microsoftClientSecret: string;
  microsoftRedirectUri: string;
  maxVoiceFailures: number;
  lockoutMinutes: number;
  rateLimitMaxRequests: number;
  rateLimitWindowMs: number;
}

export function loadConfig(overrides?: Partial<BackendConfig>): BackendConfig {
  const defaultMasterKey = Buffer.from('friday-dev-only-32-byte-enc-key!').toString('base64');
  const expectedOriginsRaw =
    process.env.WEBAUTHN_EXPECTED_ORIGINS ?? 'http://localhost:5174,http://localhost:8787';

  const base: BackendConfig = {
    nodeEnv: process.env.NODE_ENV ?? 'development',
    port: Number(process.env.PORT ?? 8787),
    host: process.env.HOST ?? '0.0.0.0',
    publicBaseUrl: process.env.PUBLIC_BASE_URL ?? 'http://localhost:8787',
    phoneAppOrigin: process.env.PHONE_APP_ORIGIN ?? 'http://localhost:5174',
    extensionOrigin: process.env.EXTENSION_ORIGIN ?? '',
    rpId: process.env.WEBAUTHN_RP_ID ?? 'localhost',
    rpName: process.env.WEBAUTHN_RP_NAME ?? 'Friday AI Assistant',
    expectedOrigins: expectedOriginsRaw
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean),
    databaseUrl: process.env.DATABASE_URL || null,
    redisUrl: process.env.REDIS_URL || null,
    masterEncryptionKey: process.env.MASTER_ENCRYPTION_KEY || defaultMasterKey,
    jwtSigningSecret:
      process.env.JWT_SIGNING_SECRET || 'friday-dev-jwt-secret-change-in-production-32chars',
    sessionTtlMinutes: Number(process.env.SESSION_TTL_MINUTES ?? 30),
    aiProvider: (process.env.AI_PROVIDER as AIProviderName) || 'mock',
    geminiApiKey: process.env.GEMINI_API_KEY ?? '',
    geminiModel: process.env.GEMINI_MODEL ?? 'gemini-2.5-flash',
    openaiApiKey: process.env.OPENAI_API_KEY ?? '',
    openaiModel: process.env.OPENAI_MODEL ?? 'gpt-4o-mini',
    anthropicApiKey: process.env.ANTHROPIC_API_KEY ?? '',
    anthropicModel: process.env.ANTHROPIC_MODEL ?? 'claude-3-5-sonnet-latest',
    googleClientId: process.env.GOOGLE_CLIENT_ID ?? '',
    googleClientSecret: process.env.GOOGLE_CLIENT_SECRET ?? '',
    googleRedirectUri:
      process.env.GOOGLE_REDIRECT_URI ?? 'http://localhost:8787/api/oauth/google/callback',
    microsoftClientId: process.env.MICROSOFT_CLIENT_ID ?? '',
    microsoftClientSecret: process.env.MICROSOFT_CLIENT_SECRET ?? '',
    microsoftRedirectUri:
      process.env.MICROSOFT_REDIRECT_URI ?? 'http://localhost:8787/api/oauth/microsoft/callback',
    maxVoiceFailures: Number(process.env.MAX_VOICE_FAILURES ?? 3),
    lockoutMinutes: Number(process.env.LOCKOUT_MINUTES ?? 15),
    rateLimitMaxRequests: Number(process.env.RATE_LIMIT_MAX_REQUESTS ?? 60),
    rateLimitWindowMs: Number(process.env.RATE_LIMIT_WINDOW_MS ?? 60000),
  };

  return { ...base, ...overrides };
}
