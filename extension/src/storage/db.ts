import Dexie, { type Table } from 'dexie';
import type {
  Action,
  FridayState,
  PermissionGrant,
  TaskRecord,
  UserSettings,
} from '@friday/shared';

export interface SettingsRow {
  key: 'primary';
  value: UserSettings;
}

export interface VaultRow {
  key: 'identity';
  userId: string;
  deviceId: string;
  devicePublicKey: string;
  encryptedVoiceEmbedding: { iv: string; ciphertext: string; salt: string } | null;
  cachedPermissions: PermissionGrant[];
}

export interface QueuedTaskRow {
  id: string;
  action: Action;
  queuedAt: number;
  attempts: number;
}

export interface InMemorySession {
  state: FridayState;
  sessionId: string | null;
  sessionToken: string | null;
  expiresAt: number;
  lockAfterTask: boolean;
}

export const DEFAULT_SETTINGS: UserSettings = {
  username: 'Isha',
  personality: 'balanced',
  shortReplyMode: false,
  voiceId: 'en_US-lessac-medium',
  sessionLengthMinutes: 30,
  wakeSensitivity: 0.65,
  muted: false,
  backendUrl: 'http://localhost:8787',
};

/**
 * Section 9.1: Local IndexedDB storage (settings, vault, tasks, queue).
 * Active session state is strictly IN-MEMORY ONLY and cleared on lock.
 */
class FridayDatabase extends Dexie {
  settings!: Table<SettingsRow, string>;
  vault!: Table<VaultRow, string>;
  tasks!: Table<TaskRecord, string>;
  queue!: Table<QueuedTaskRow, string>;

  constructor() {
    super('FridayAIExtensionDB');
    this.version(1).stores({
      settings: 'key',
      vault: 'key',
      tasks: 'id, startedAt, status',
      queue: 'id, queuedAt',
    });
  }
}

export const db = new FridayDatabase();

export async function getSettings(): Promise<UserSettings> {
  const row = await db.settings.get('primary');
  return row ? { ...DEFAULT_SETTINGS, ...row.value } : DEFAULT_SETTINGS;
}

export async function saveSettings(partial: Partial<UserSettings>): Promise<UserSettings> {
  const current = await getSettings();
  const next = { ...current, ...partial };
  await db.settings.put({ key: 'primary', value: next });
  return next;
}

export async function getVault(): Promise<VaultRow | undefined> {
  return db.vault.get('identity');
}

export async function saveVault(vault: VaultRow): Promise<void> {
  await db.vault.put(vault);
}

export async function saveTaskRecord(task: TaskRecord): Promise<void> {
  await db.tasks.put(task);
}

export async function listRecentTasks(limit = 20): Promise<TaskRecord[]> {
  return db.tasks.orderBy('startedAt').reverse().limit(limit).toArray();
}

export async function enqueueOfflineTask(action: Action): Promise<void> {
  await db.queue.put({
    id: action.id,
    action,
    queuedAt: Date.now(),
    attempts: 0,
  });
}

export async function listQueuedTasks(): Promise<QueuedTaskRow[]> {
  return db.queue.orderBy('queuedAt').toArray();
}

export async function removeQueuedTask(id: string): Promise<void> {
  await db.queue.delete(id);
}
