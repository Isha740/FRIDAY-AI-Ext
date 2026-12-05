import { Pool } from 'pg';
import type { AuditLogEntry, PermissionGrant, RiskTier, Step } from '@friday/shared';

export interface UserRow {
  id: string;
  username: string;
  createdAt: string;
}

export interface DeviceRow {
  id: string;
  userId: string;
  type: 'browser' | 'phone';
  name: string;
  publicKey: string;
  boundAt: string;
  revokedAt: string | null;
}

export interface WebAuthnCredentialRow {
  id: string;
  userId: string;
  deviceId: string;
  credentialId: string;
  publicKey: string;
  signCount: number;
  transports: string[];
}

export interface SessionRow {
  id: string;
  userId: string;
  deviceId: string;
  issuedAt: string;
  expiresAt: string;
  revokedAt: string | null;
}

export interface OAuthConnectionRow {
  id: string;
  userId: string;
  provider: 'google' | 'microsoft';
  scopes: string[];
  encryptedRefreshToken: string;
  status: 'active' | 'revoked' | 'expired';
}

export interface TaskRow {
  id: string;
  userId: string;
  sessionId: string;
  actionType: string;
  params: Record<string, unknown>;
  riskTier: RiskTier;
  status: 'pending' | 'running' | 'done' | 'failed' | 'cancelled';
  createdAt: string;
  finishedAt: string | null;
}

export interface ApprovalRow {
  id: string;
  taskId: string;
  deviceId: string | null;
  requestedAt: string;
  decidedAt: string | null;
  decision: 'approved' | 'denied' | 'expired' | null;
  challenge: string;
}

export interface RecoveryCodeRow {
  id: string;
  userId: string;
  codeHash: string;
  usedAt: string | null;
}

export interface LockoutRow {
  userId: string;
  failedCount: number;
  lockedUntil: string | null;
}

export interface DataStore {
  ping(): Promise<boolean>;
  close(): Promise<void>;

  createUser(user: UserRow): Promise<UserRow>;
  getUserById(userId: string): Promise<UserRow | null>;
  getUserByUsername(username: string): Promise<UserRow | null>;

  createDevice(device: DeviceRow): Promise<DeviceRow>;
  getDeviceById(deviceId: string): Promise<DeviceRow | null>;
  listDevices(userId: string): Promise<DeviceRow[]>;
  revokeDevice(userId: string, deviceId: string): Promise<void>;
  revokeAllUserDevices(userId: string): Promise<void>;

  saveWebAuthnCredential(cred: WebAuthnCredentialRow): Promise<void>;
  listWebAuthnCredentials(userId: string): Promise<WebAuthnCredentialRow[]>;
  getWebAuthnCredentialById(credentialId: string): Promise<WebAuthnCredentialRow | null>;
  updateWebAuthnSignCount(credentialId: string, signCount: number): Promise<void>;

  createSession(session: SessionRow): Promise<SessionRow>;
  getSessionById(sessionId: string): Promise<SessionRow | null>;
  revokeSession(sessionId: string): Promise<void>;
  revokeAllUserSessions(userId: string): Promise<void>;

  upsertOAuthConnection(conn: OAuthConnectionRow): Promise<void>;
  getOAuthConnection(userId: string, provider: 'google' | 'microsoft'): Promise<OAuthConnectionRow | null>;
  listOAuthConnections(userId: string): Promise<OAuthConnectionRow[]>;
  revokeOAuthConnection(userId: string, provider: 'google' | 'microsoft'): Promise<void>;
  revokeAllOAuthConnections(userId: string): Promise<void>;

  setPermission(userId: string, actionType: string, allowed: boolean): Promise<void>;
  listPermissions(userId: string): Promise<PermissionGrant[]>;

  createTask(task: TaskRow): Promise<void>;
  getTaskById(taskId: string): Promise<TaskRow | null>;
  updateTaskStatus(taskId: string, status: TaskRow['status'], finishedAt?: string | null): Promise<void>;
  listTasks(userId: string, limit?: number): Promise<TaskRow[]>;
  saveTaskSteps(taskId: string, steps: Step[]): Promise<void>;
  getTaskSteps(taskId: string): Promise<Step[]>;

  createApproval(approval: ApprovalRow): Promise<void>;
  getApprovalById(approvalId: string): Promise<ApprovalRow | null>;
  listPendingApprovals(userId: string): Promise<ApprovalRow[]>;
  decideApproval(approvalId: string, deviceId: string, decision: 'approved' | 'denied' | 'expired'): Promise<void>;

  saveRecoveryCodes(codes: RecoveryCodeRow[]): Promise<void>;
  consumeRecoveryCode(userId: string, codeHash: string): Promise<boolean>;

  getLastAuditEntry(userId: string): Promise<AuditLogEntry | null>;
  appendAuditEntry(entry: AuditLogEntry): Promise<void>;
  listAuditEntries(userId: string): Promise<AuditLogEntry[]>;

  getLockout(userId: string): Promise<LockoutRow>;
  setLockout(row: LockoutRow): Promise<void>;
}

export class InMemoryDataStore implements DataStore {
  private users = new Map<string, UserRow>();
  private devices = new Map<string, DeviceRow>();
  private credentials = new Map<string, WebAuthnCredentialRow>();
  private sessions = new Map<string, SessionRow>();
  private oauth = new Map<string, OAuthConnectionRow>();
  private permissions = new Map<string, Map<string, PermissionGrant>>();
  private tasks = new Map<string, TaskRow>();
  private taskSteps = new Map<string, Step[]>();
  private approvals = new Map<string, ApprovalRow>();
  private recoveryCodes: RecoveryCodeRow[] = [];
  private auditLogs = new Map<string, AuditLogEntry[]>();
  private lockouts = new Map<string, LockoutRow>();

  async ping(): Promise<boolean> {
    return true;
  }

  async close(): Promise<void> {}

  async createUser(user: UserRow): Promise<UserRow> {
    this.users.set(user.id, user);
    return user;
  }

  async getUserById(userId: string): Promise<UserRow | null> {
    return this.users.get(userId) ?? null;
  }

  async getUserByUsername(username: string): Promise<UserRow | null> {
    for (const u of this.users.values()) {
      if (u.username.toLowerCase() === username.toLowerCase()) return u;
    }
    return null;
  }

  async createDevice(device: DeviceRow): Promise<DeviceRow> {
    this.devices.set(device.id, device);
    return device;
  }

  async getDeviceById(deviceId: string): Promise<DeviceRow | null> {
    return this.devices.get(deviceId) ?? null;
  }

  async listDevices(userId: string): Promise<DeviceRow[]> {
    return Array.from(this.devices.values()).filter((d) => d.userId === userId);
  }

  async revokeDevice(userId: string, deviceId: string): Promise<void> {
    const dev = this.devices.get(deviceId);
    if (dev && dev.userId === userId) {
      dev.revokedAt = new Date().toISOString();
    }
  }

  async revokeAllUserDevices(userId: string): Promise<void> {
    const now = new Date().toISOString();
    for (const dev of this.devices.values()) {
      if (dev.userId === userId && !dev.revokedAt) {
        dev.revokedAt = now;
      }
    }
  }

  async saveWebAuthnCredential(cred: WebAuthnCredentialRow): Promise<void> {
    this.credentials.set(cred.credentialId, cred);
  }

  async listWebAuthnCredentials(userId: string): Promise<WebAuthnCredentialRow[]> {
    return Array.from(this.credentials.values()).filter((c) => c.userId === userId);
  }

  async getWebAuthnCredentialById(credentialId: string): Promise<WebAuthnCredentialRow | null> {
    return this.credentials.get(credentialId) ?? null;
  }

  async updateWebAuthnSignCount(credentialId: string, signCount: number): Promise<void> {
    const c = this.credentials.get(credentialId);
    if (c) c.signCount = signCount;
  }

  async createSession(session: SessionRow): Promise<SessionRow> {
    this.sessions.set(session.id, session);
    return session;
  }

  async getSessionById(sessionId: string): Promise<SessionRow | null> {
    return this.sessions.get(sessionId) ?? null;
  }

  async revokeSession(sessionId: string): Promise<void> {
    const s = this.sessions.get(sessionId);
    if (s && !s.revokedAt) s.revokedAt = new Date().toISOString();
  }

  async revokeAllUserSessions(userId: string): Promise<void> {
    const now = new Date().toISOString();
    for (const s of this.sessions.values()) {
      if (s.userId === userId && !s.revokedAt) s.revokedAt = now;
    }
  }

  async upsertOAuthConnection(conn: OAuthConnectionRow): Promise<void> {
    this.oauth.set(`${conn.userId}:${conn.provider}`, conn);
  }

  async getOAuthConnection(userId: string, provider: 'google' | 'microsoft'): Promise<OAuthConnectionRow | null> {
    return this.oauth.get(`${userId}:${provider}`) ?? null;
  }

  async listOAuthConnections(userId: string): Promise<OAuthConnectionRow[]> {
    return Array.from(this.oauth.values()).filter((c) => c.userId === userId);
  }

  async revokeOAuthConnection(userId: string, provider: 'google' | 'microsoft'): Promise<void> {
    const c = this.oauth.get(`${userId}:${provider}`);
    if (c) c.status = 'revoked';
  }

  async revokeAllOAuthConnections(userId: string): Promise<void> {
    for (const c of this.oauth.values()) {
      if (c.userId === userId) c.status = 'revoked';
    }
  }

  async setPermission(userId: string, actionType: string, allowed: boolean): Promise<void> {
    let map = this.permissions.get(userId);
    if (!map) {
      map = new Map();
      this.permissions.set(userId, map);
    }
    map.set(actionType, { actionType, allowed, grantedAt: Date.now() });
  }

  async listPermissions(userId: string): Promise<PermissionGrant[]> {
    const map = this.permissions.get(userId);
    return map ? Array.from(map.values()) : [];
  }

  async createTask(task: TaskRow): Promise<void> {
    this.tasks.set(task.id, task);
  }

  async getTaskById(taskId: string): Promise<TaskRow | null> {
    return this.tasks.get(taskId) ?? null;
  }

  async updateTaskStatus(taskId: string, status: TaskRow['status'], finishedAt?: string | null): Promise<void> {
    const t = this.tasks.get(taskId);
    if (t) {
      t.status = status;
      if (finishedAt !== undefined) t.finishedAt = finishedAt;
    }
  }

  async listTasks(userId: string, limit = 50): Promise<TaskRow[]> {
    return Array.from(this.tasks.values())
      .filter((t) => t.userId === userId)
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
      .slice(0, limit);
  }

  async saveTaskSteps(taskId: string, steps: Step[]): Promise<void> {
    this.taskSteps.set(taskId, steps);
  }

  async getTaskSteps(taskId: string): Promise<Step[]> {
    return this.taskSteps.get(taskId) ?? [];
  }

  async createApproval(approval: ApprovalRow): Promise<void> {
    this.approvals.set(approval.id, approval);
  }

  async getApprovalById(approvalId: string): Promise<ApprovalRow | null> {
    return this.approvals.get(approvalId) ?? null;
  }

  async listPendingApprovals(userId: string): Promise<ApprovalRow[]> {
    const pending: ApprovalRow[] = [];
    for (const app of this.approvals.values()) {
      if (app.decision !== null) continue;
      const task = this.tasks.get(app.taskId);
      if (task && task.userId === userId) pending.push(app);
    }
    return pending;
  }

  async decideApproval(
    approvalId: string,
    deviceId: string,
    decision: 'approved' | 'denied' | 'expired'
  ): Promise<void> {
    const a = this.approvals.get(approvalId);
    if (a) {
      a.deviceId = deviceId;
      a.decision = decision;
      a.decidedAt = new Date().toISOString();
    }
  }

  async saveRecoveryCodes(codes: RecoveryCodeRow[]): Promise<void> {
    this.recoveryCodes.push(...codes);
  }

  async consumeRecoveryCode(userId: string, codeHash: string): Promise<boolean> {
    const found = this.recoveryCodes.find(
      (c) => c.userId === userId && c.codeHash === codeHash && c.usedAt === null
    );
    if (!found) return false;
    found.usedAt = new Date().toISOString();
    return true;
  }

  async getLastAuditEntry(userId: string): Promise<AuditLogEntry | null> {
    const list = this.auditLogs.get(userId) ?? [];
    return list.length > 0 ? list[list.length - 1]! : null;
  }

  async appendAuditEntry(entry: AuditLogEntry): Promise<void> {
    const list = this.auditLogs.get(entry.userId) ?? [];
    list.push(entry);
    this.auditLogs.set(entry.userId, list);
  }

  async listAuditEntries(userId: string): Promise<AuditLogEntry[]> {
    return [...(this.auditLogs.get(userId) ?? [])];
  }

  async getLockout(userId: string): Promise<LockoutRow> {
    return this.lockouts.get(userId) ?? { userId, failedCount: 0, lockedUntil: null };
  }

  async setLockout(row: LockoutRow): Promise<void> {
    this.lockouts.set(row.userId, row);
  }
}

export class PostgresDataStore implements DataStore {
  private pool: Pool;

  constructor(databaseUrl: string) {
    this.pool = new Pool({ connectionString: databaseUrl });
  }

  async ping(): Promise<boolean> {
    await this.pool.query('SELECT 1');
    return true;
  }

  async close(): Promise<void> {
    await this.pool.end();
  }

  async createUser(user: UserRow): Promise<UserRow> {
    await this.pool.query(
      'INSERT INTO users (id, username, created_at) VALUES ($1, $2, $3)',
      [user.id, user.username, user.createdAt]
    );
    return user;
  }

  async getUserById(userId: string): Promise<UserRow | null> {
    const res = await this.pool.query(
      'SELECT id, username, created_at FROM users WHERE id = $1',
      [userId]
    );
    const r = res.rows[0];
    return r ? { id: r.id, username: r.username, createdAt: new Date(r.created_at).toISOString() } : null;
  }

  async getUserByUsername(username: string): Promise<UserRow | null> {
    const res = await this.pool.query(
      'SELECT id, username, created_at FROM users WHERE LOWER(username) = LOWER($1)',
      [username]
    );
    const r = res.rows[0];
    return r ? { id: r.id, username: r.username, createdAt: new Date(r.created_at).toISOString() } : null;
  }

  async createDevice(device: DeviceRow): Promise<DeviceRow> {
    await this.pool.query(
      'INSERT INTO devices (id, user_id, type, name, public_key, bound_at, revoked_at) VALUES ($1,$2,$3,$4,$5,$6,$7)',
      [device.id, device.userId, device.type, device.name, device.publicKey, device.boundAt, device.revokedAt]
    );
    return device;
  }

  async getDeviceById(deviceId: string): Promise<DeviceRow | null> {
    const res = await this.pool.query('SELECT * FROM devices WHERE id = $1', [deviceId]);
    const r = res.rows[0];
    return r
      ? {
          id: r.id,
          userId: r.user_id,
          type: r.type,
          name: r.name,
          publicKey: r.public_key,
          boundAt: new Date(r.bound_at).toISOString(),
          revokedAt: r.revoked_at ? new Date(r.revoked_at).toISOString() : null,
        }
      : null;
  }

  async listDevices(userId: string): Promise<DeviceRow[]> {
    const res = await this.pool.query('SELECT * FROM devices WHERE user_id = $1 ORDER BY bound_at DESC', [userId]);
    return res.rows.map((r) => ({
      id: r.id,
      userId: r.user_id,
      type: r.type,
      name: r.name,
      publicKey: r.public_key,
      boundAt: new Date(r.bound_at).toISOString(),
      revokedAt: r.revoked_at ? new Date(r.revoked_at).toISOString() : null,
    }));
  }

  async revokeDevice(userId: string, deviceId: string): Promise<void> {
    await this.pool.query('UPDATE devices SET revoked_at = NOW() WHERE user_id = $1 AND id = $2', [userId, deviceId]);
  }

  async revokeAllUserDevices(userId: string): Promise<void> {
    await this.pool.query('UPDATE devices SET revoked_at = NOW() WHERE user_id = $1 AND revoked_at IS NULL', [userId]);
  }

  async saveWebAuthnCredential(cred: WebAuthnCredentialRow): Promise<void> {
    await this.pool.query(
      `INSERT INTO webauthn_credentials (id, user_id, device_id, credential_id, public_key, sign_count, transports)
       VALUES ($1,$2,$3,$4,$5,$6,$7)`,
      [cred.id, cred.userId, cred.deviceId, cred.credentialId, cred.publicKey, cred.signCount, JSON.stringify(cred.transports)]
    );
  }

  async listWebAuthnCredentials(userId: string): Promise<WebAuthnCredentialRow[]> {
    const res = await this.pool.query('SELECT * FROM webauthn_credentials WHERE user_id = $1', [userId]);
    return res.rows.map((r) => ({
      id: r.id,
      userId: r.user_id,
      deviceId: r.device_id,
      credentialId: r.credential_id,
      publicKey: r.public_key,
      signCount: Number(r.sign_count),
      transports: r.transports ?? [],
    }));
  }

  async getWebAuthnCredentialById(credentialId: string): Promise<WebAuthnCredentialRow | null> {
    const res = await this.pool.query('SELECT * FROM webauthn_credentials WHERE credential_id = $1', [credentialId]);
    const r = res.rows[0];
    return r
      ? {
          id: r.id,
          userId: r.user_id,
          deviceId: r.device_id,
          credentialId: r.credential_id,
          publicKey: r.public_key,
          signCount: Number(r.sign_count),
          transports: r.transports ?? [],
        }
      : null;
  }

  async updateWebAuthnSignCount(credentialId: string, signCount: number): Promise<void> {
    await this.pool.query('UPDATE webauthn_credentials SET sign_count = $1 WHERE credential_id = $2', [
      signCount,
      credentialId,
    ]);
  }

  async createSession(session: SessionRow): Promise<SessionRow> {
    await this.pool.query(
      'INSERT INTO sessions (id, user_id, device_id, issued_at, expires_at, revoked_at) VALUES ($1,$2,$3,$4,$5,$6)',
      [session.id, session.userId, session.deviceId, session.issuedAt, session.expiresAt, session.revokedAt]
    );
    return session;
  }

  async getSessionById(sessionId: string): Promise<SessionRow | null> {
    const res = await this.pool.query('SELECT * FROM sessions WHERE id = $1', [sessionId]);
    const r = res.rows[0];
    return r
      ? {
          id: r.id,
          userId: r.user_id,
          deviceId: r.device_id,
          issuedAt: new Date(r.issued_at).toISOString(),
          expiresAt: new Date(r.expires_at).toISOString(),
          revokedAt: r.revoked_at ? new Date(r.revoked_at).toISOString() : null,
        }
      : null;
  }

  async revokeSession(sessionId: string): Promise<void> {
    await this.pool.query('UPDATE sessions SET revoked_at = NOW() WHERE id = $1 AND revoked_at IS NULL', [sessionId]);
  }

  async revokeAllUserSessions(userId: string): Promise<void> {
    await this.pool.query('UPDATE sessions SET revoked_at = NOW() WHERE user_id = $1 AND revoked_at IS NULL', [userId]);
  }

  async upsertOAuthConnection(conn: OAuthConnectionRow): Promise<void> {
    await this.pool.query(
      `INSERT INTO oauth_connections (id, user_id, provider, scopes, encrypted_refresh_token, status, updated_at)
       VALUES ($1,$2,$3,$4,$5,$6,NOW())
       ON CONFLICT (user_id, provider)
       DO UPDATE SET scopes = EXCLUDED.scopes, encrypted_refresh_token = EXCLUDED.encrypted_refresh_token, status = EXCLUDED.status, updated_at = NOW()`,
      [conn.id, conn.userId, conn.provider, JSON.stringify(conn.scopes), conn.encryptedRefreshToken, conn.status]
    );
  }

  async getOAuthConnection(userId: string, provider: 'google' | 'microsoft'): Promise<OAuthConnectionRow | null> {
    const res = await this.pool.query('SELECT * FROM oauth_connections WHERE user_id = $1 AND provider = $2', [
      userId,
      provider,
    ]);
    const r = res.rows[0];
    return r
      ? {
          id: r.id,
          userId: r.user_id,
          provider: r.provider,
          scopes: r.scopes ?? [],
          encryptedRefreshToken: r.encrypted_refresh_token,
          status: r.status,
        }
      : null;
  }

  async listOAuthConnections(userId: string): Promise<OAuthConnectionRow[]> {
    const res = await this.pool.query('SELECT * FROM oauth_connections WHERE user_id = $1', [userId]);
    return res.rows.map((r) => ({
      id: r.id,
      userId: r.user_id,
      provider: r.provider,
      scopes: r.scopes ?? [],
      encryptedRefreshToken: r.encrypted_refresh_token,
      status: r.status,
    }));
  }

  async revokeOAuthConnection(userId: string, provider: 'google' | 'microsoft'): Promise<void> {
    await this.pool.query(
      "UPDATE oauth_connections SET status = 'revoked', updated_at = NOW() WHERE user_id = $1 AND provider = $2",
      [userId, provider]
    );
  }

  async revokeAllOAuthConnections(userId: string): Promise<void> {
    await this.pool.query(
      "UPDATE oauth_connections SET status = 'revoked', updated_at = NOW() WHERE user_id = $1",
      [userId]
    );
  }

  async setPermission(userId: string, actionType: string, allowed: boolean): Promise<void> {
    await this.pool.query(
      `INSERT INTO permissions (id, user_id, action_type, allowed, granted_at)
       VALUES (gen_random_uuid(), $1, $2, $3, NOW())
       ON CONFLICT (user_id, action_type)
       DO UPDATE SET allowed = EXCLUDED.allowed, granted_at = NOW()`,
      [userId, actionType, allowed]
    );
  }

  async listPermissions(userId: string): Promise<PermissionGrant[]> {
    const res = await this.pool.query('SELECT action_type, allowed, granted_at FROM permissions WHERE user_id = $1', [
      userId,
    ]);
    return res.rows.map((r) => ({
      actionType: r.action_type,
      allowed: r.allowed,
      grantedAt: new Date(r.granted_at).getTime(),
    }));
  }

  async createTask(task: TaskRow): Promise<void> {
    await this.pool.query(
      `INSERT INTO tasks (id, user_id, session_id, action_type, params, risk_tier, status, created_at, finished_at)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)`,
      [
        task.id,
        task.userId,
        task.sessionId,
        task.actionType,
        JSON.stringify(task.params),
        task.riskTier,
        task.status,
        task.createdAt,
        task.finishedAt,
      ]
    );
  }

  async getTaskById(taskId: string): Promise<TaskRow | null> {
    const res = await this.pool.query('SELECT * FROM tasks WHERE id = $1', [taskId]);
    const r = res.rows[0];
    return r
      ? {
          id: r.id,
          userId: r.user_id,
          sessionId: r.session_id,
          actionType: r.action_type,
          params: r.params ?? {},
          riskTier: r.risk_tier,
          status: r.status,
          createdAt: new Date(r.created_at).toISOString(),
          finishedAt: r.finished_at ? new Date(r.finished_at).toISOString() : null,
        }
      : null;
  }

  async updateTaskStatus(taskId: string, status: TaskRow['status'], finishedAt?: string | null): Promise<void> {
    await this.pool.query('UPDATE tasks SET status = $1, finished_at = COALESCE($2, finished_at) WHERE id = $3', [
      status,
      finishedAt ?? null,
      taskId,
    ]);
  }

  async listTasks(userId: string, limit = 50): Promise<TaskRow[]> {
    const res = await this.pool.query(
      'SELECT * FROM tasks WHERE user_id = $1 ORDER BY created_at DESC LIMIT $2',
      [userId, limit]
    );
    return res.rows.map((r) => ({
      id: r.id,
      userId: r.user_id,
      sessionId: r.session_id,
      actionType: r.action_type,
      params: r.params ?? {},
      riskTier: r.risk_tier,
      status: r.status,
      createdAt: new Date(r.created_at).toISOString(),
      finishedAt: r.finished_at ? new Date(r.finished_at).toISOString() : null,
    }));
  }

  async saveTaskSteps(taskId: string, steps: Step[]): Promise<void> {
    for (const s of steps) {
      await this.pool.query(
        `INSERT INTO task_steps (id, task_id, step_no, tool, status, reversible, result)
         VALUES (gen_random_uuid(), $1, $2, $3, $4, $5, $6)
         ON CONFLICT (task_id, step_no)
         DO UPDATE SET status = EXCLUDED.status, result = EXCLUDED.result`,
        [taskId, s.stepNo, s.tool, s.status, s.reversible, JSON.stringify(s.result ?? null)]
      );
    }
  }

  async getTaskSteps(taskId: string): Promise<Step[]> {
    const res = await this.pool.query('SELECT * FROM task_steps WHERE task_id = $1 ORDER BY step_no ASC', [taskId]);
    return res.rows.map((r) => ({
      stepNo: r.step_no,
      tool: r.tool,
      status: r.status,
      reversible: r.reversible,
      result: r.result ?? undefined,
    }));
  }

  async createApproval(approval: ApprovalRow): Promise<void> {
    await this.pool.query(
      `INSERT INTO approvals (id, task_id, device_id, requested_at, decided_at, decision, challenge)
       VALUES ($1,$2,$3,$4,$5,$6,$7)`,
      [
        approval.id,
        approval.taskId,
        approval.deviceId,
        approval.requestedAt,
        approval.decidedAt,
        approval.decision,
        approval.challenge,
      ]
    );
  }

  async getApprovalById(approvalId: string): Promise<ApprovalRow | null> {
    const res = await this.pool.query('SELECT * FROM approvals WHERE id = $1', [approvalId]);
    const r = res.rows[0];
    return r
      ? {
          id: r.id,
          taskId: r.task_id,
          deviceId: r.device_id,
          requestedAt: new Date(r.requested_at).toISOString(),
          decidedAt: r.decided_at ? new Date(r.decided_at).toISOString() : null,
          decision: r.decision,
          challenge: r.challenge,
        }
      : null;
  }

  async listPendingApprovals(userId: string): Promise<ApprovalRow[]> {
    const res = await this.pool.query(
      `SELECT a.* FROM approvals a
       JOIN tasks t ON t.id = a.task_id
       WHERE t.user_id = $1 AND a.decision IS NULL
       ORDER BY a.requested_at DESC`,
      [userId]
    );
    return res.rows.map((r) => ({
      id: r.id,
      taskId: r.task_id,
      deviceId: r.device_id,
      requestedAt: new Date(r.requested_at).toISOString(),
      decidedAt: r.decided_at ? new Date(r.decided_at).toISOString() : null,
      decision: r.decision,
      challenge: r.challenge,
    }));
  }

  async decideApproval(
    approvalId: string,
    deviceId: string,
    decision: 'approved' | 'denied' | 'expired'
  ): Promise<void> {
    await this.pool.query(
      'UPDATE approvals SET device_id = $1, decision = $2, decided_at = NOW() WHERE id = $3',
      [deviceId, decision, approvalId]
    );
  }

  async saveRecoveryCodes(codes: RecoveryCodeRow[]): Promise<void> {
    for (const c of codes) {
      await this.pool.query(
        'INSERT INTO recovery_codes (id, user_id, code_hash, used_at) VALUES ($1,$2,$3,$4)',
        [c.id, c.userId, c.codeHash, c.usedAt]
      );
    }
  }

  async consumeRecoveryCode(userId: string, codeHash: string): Promise<boolean> {
    const res = await this.pool.query(
      `UPDATE recovery_codes SET used_at = NOW()
       WHERE id = (
         SELECT id FROM recovery_codes WHERE user_id = $1 AND code_hash = $2 AND used_at IS NULL LIMIT 1
       )
       RETURNING id`,
      [userId, codeHash]
    );
    return (res.rowCount ?? 0) > 0;
  }

  async getLastAuditEntry(userId: string): Promise<AuditLogEntry | null> {
    const res = await this.pool.query(
      'SELECT id, user_id, event, details, created_at, prev_hash, hash FROM audit_log WHERE user_id = $1 ORDER BY seq DESC LIMIT 1',
      [userId]
    );
    const r = res.rows[0];
    return r
      ? {
          id: r.id,
          userId: r.user_id,
          event: r.event,
          details: r.details ?? {},
          createdAt: new Date(r.created_at).toISOString(),
          prevHash: r.prev_hash,
          hash: r.hash,
        }
      : null;
  }

  async appendAuditEntry(entry: AuditLogEntry): Promise<void> {
    await this.pool.query(
      'INSERT INTO audit_log (id, user_id, event, details, created_at, prev_hash, hash) VALUES ($1,$2,$3,$4,$5,$6,$7)',
      [entry.id, entry.userId, entry.event, JSON.stringify(entry.details), entry.createdAt, entry.prevHash, entry.hash]
    );
  }

  async listAuditEntries(userId: string): Promise<AuditLogEntry[]> {
    const res = await this.pool.query(
      'SELECT id, user_id, event, details, created_at, prev_hash, hash FROM audit_log WHERE user_id = $1 ORDER BY seq ASC',
      [userId]
    );
    return res.rows.map((r) => ({
      id: r.id,
      userId: r.user_id,
      event: r.event,
      details: r.details ?? {},
      createdAt: new Date(r.created_at).toISOString(),
      prevHash: r.prev_hash,
      hash: r.hash,
    }));
  }

  async getLockout(userId: string): Promise<LockoutRow> {
    const res = await this.pool.query('SELECT user_id, failed_count, locked_until FROM lockouts WHERE user_id = $1', [
      userId,
    ]);
    const r = res.rows[0];
    return r
      ? {
          userId: r.user_id,
          failedCount: r.failed_count,
          lockedUntil: r.locked_until ? new Date(r.locked_until).toISOString() : null,
        }
      : { userId, failedCount: 0, lockedUntil: null };
  }

  async setLockout(row: LockoutRow): Promise<void> {
    await this.pool.query(
      `INSERT INTO lockouts (user_id, failed_count, locked_until)
       VALUES ($1,$2,$3)
       ON CONFLICT (user_id)
       DO UPDATE SET failed_count = EXCLUDED.failed_count, locked_until = EXCLUDED.locked_until`,
      [row.userId, row.failedCount, row.lockedUntil]
    );
  }
}
