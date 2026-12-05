import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { mapOAuthScopesToActionTypes, type OAuthProvider } from '@friday/shared';
import type { BackendConfig } from '../config.js';
import type { DataStore } from '../db/store.js';
import { AuditService } from './audit.js';
import { decryptBackendSecret, encryptBackendSecret } from './crypto.js';

interface PendingPkce {
  userId: string;
  provider: OAuthProvider;
  codeVerifier: string;
  scopes: string[];
  createdAt: number;
}

export class OAuthBrokerService {
  private pendingStates = new Map<string, PendingPkce>();

  constructor(
    private readonly config: BackendConfig,
    private readonly store: DataStore,
    private readonly audit: AuditService
  ) {}

  startPkceFlow(params: {
    userId: string;
    provider: OAuthProvider;
    scopes: string[];
  }): { authorizationUrl: string; state: string } {
    const state = randomBytes(24).toString('base64url');
    const codeVerifier = randomBytes(48).toString('base64url');
    const codeChallenge = createHash('sha256').update(codeVerifier).digest('base64url');

    this.pendingStates.set(state, {
      userId: params.userId,
      provider: params.provider,
      codeVerifier,
      scopes: params.scopes,
      createdAt: Date.now(),
    });

    const scopeStr = params.scopes.join(' ');
    if (params.provider === 'google') {
      const url = new URL('https://accounts.google.com/o/oauth2/v2/auth');
      url.searchParams.set('client_id', this.config.googleClientId || 'unconfigured-google-client');
      url.searchParams.set('redirect_uri', this.config.googleRedirectUri);
      url.searchParams.set('response_type', 'code');
      url.searchParams.set('scope', scopeStr);
      url.searchParams.set('access_type', 'offline');
      url.searchParams.set('prompt', 'consent');
      url.searchParams.set('code_challenge', codeChallenge);
      url.searchParams.set('code_challenge_method', 'S256');
      url.searchParams.set('state', state);
      return { authorizationUrl: url.toString(), state };
    }

    const url = new URL('https://login.microsoftonline.com/common/oauth2/v2.0/authorize');
    url.searchParams.set('client_id', this.config.microsoftClientId || 'unconfigured-ms-client');
    url.searchParams.set('redirect_uri', this.config.microsoftRedirectUri);
    url.searchParams.set('response_type', 'code');
    url.searchParams.set('scope', `${scopeStr} offline_access`);
    url.searchParams.set('code_challenge', codeChallenge);
    url.searchParams.set('code_challenge_method', 'S256');
    url.searchParams.set('state', state);
    return { authorizationUrl: url.toString(), state };
  }

  async handleCallback(params: {
    provider: OAuthProvider;
    code: string;
    state: string;
  }): Promise<{ userId: string; scopes: string[]; grantedActions: string[] }> {
    const pending = this.pendingStates.get(params.state);
    if (!pending || pending.provider !== params.provider) {
      throw new Error('Invalid or expired OAuth state.');
    }
    this.pendingStates.delete(params.state);

    let refreshToken = `sandbox_refresh_${params.provider}_${randomBytes(12).toString('hex')}`;

    if (params.provider === 'google' && this.config.googleClientId && this.config.googleClientSecret) {
      const res = await fetch('https://oauth2.googleapis.com/token', {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({
          client_id: this.config.googleClientId,
          client_secret: this.config.googleClientSecret,
          code: params.code,
          code_verifier: pending.codeVerifier,
          grant_type: 'authorization_code',
          redirect_uri: this.config.googleRedirectUri,
        }),
      });
      if (!res.ok) throw new Error(`Google token exchange failed (${res.status}).`);
      const data = (await res.json()) as { refresh_token?: string; access_token?: string };
      refreshToken = data.refresh_token ?? data.access_token ?? refreshToken;
    } else if (
      params.provider === 'microsoft' &&
      this.config.microsoftClientId &&
      this.config.microsoftClientSecret
    ) {
      const res = await fetch('https://login.microsoftonline.com/common/oauth2/v2.0/token', {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({
          client_id: this.config.microsoftClientId,
          client_secret: this.config.microsoftClientSecret,
          code: params.code,
          code_verifier: pending.codeVerifier,
          grant_type: 'authorization_code',
          redirect_uri: this.config.microsoftRedirectUri,
        }),
      });
      if (!res.ok) throw new Error(`Microsoft token exchange failed (${res.status}).`);
      const data = (await res.json()) as { refresh_token?: string; access_token?: string };
      refreshToken = data.refresh_token ?? data.access_token ?? refreshToken;
    }

    const encryptedRefreshToken = encryptBackendSecret(
      refreshToken,
      this.config.masterEncryptionKey
    );

    await this.store.upsertOAuthConnection({
      id: randomUUID(),
      userId: pending.userId,
      provider: params.provider,
      scopes: pending.scopes,
      encryptedRefreshToken,
      status: 'active',
    });

    const grantedActions = mapOAuthScopesToActionTypes(pending.scopes);
    for (const actionType of grantedActions) {
      await this.store.setPermission(pending.userId, actionType, true);
    }

    await this.audit.record(pending.userId, 'oauth_connected', {
      provider: params.provider,
      scopes: pending.scopes,
      grantedActions,
    });

    return { userId: pending.userId, scopes: pending.scopes, grantedActions };
  }

  async getAccessToken(userId: string, provider: OAuthProvider): Promise<string | null> {
    const conn = await this.store.getOAuthConnection(userId, provider);
    if (!conn || conn.status !== 'active') return null;

    const refreshToken = decryptBackendSecret(
      conn.encryptedRefreshToken,
      this.config.masterEncryptionKey
    );

    if (refreshToken.startsWith('sandbox_refresh_')) {
      return null;
    }

    if (provider === 'google' && this.config.googleClientId && this.config.googleClientSecret) {
      const res = await fetch('https://oauth2.googleapis.com/token', {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({
          client_id: this.config.googleClientId,
          client_secret: this.config.googleClientSecret,
          refresh_token: refreshToken,
          grant_type: 'refresh_token',
        }),
      });
      if (!res.ok) return null;
      const data = (await res.json()) as { access_token?: string };
      return data.access_token ?? null;
    }

    if (provider === 'microsoft' && this.config.microsoftClientId && this.config.microsoftClientSecret) {
      const res = await fetch('https://login.microsoftonline.com/common/oauth2/v2.0/token', {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({
          client_id: this.config.microsoftClientId,
          client_secret: this.config.microsoftClientSecret,
          refresh_token: refreshToken,
          grant_type: 'refresh_token',
        }),
      });
      if (!res.ok) return null;
      const data = (await res.json()) as { access_token?: string };
      return data.access_token ?? null;
    }

    return null;
  }

  async revokeProvider(userId: string, provider: OAuthProvider): Promise<void> {
    const conn = await this.store.getOAuthConnection(userId, provider);
    if (!conn) return;

    const actions = mapOAuthScopesToActionTypes(conn.scopes);
    for (const actionType of actions) {
      await this.store.setPermission(userId, actionType, false);
    }
    await this.store.revokeOAuthConnection(userId, provider);
    await this.audit.record(userId, 'oauth_revoked', { provider });
  }
}
