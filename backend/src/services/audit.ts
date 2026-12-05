import { randomUUID } from 'node:crypto';
import {
  computeAuditEntryHash,
  verifyAuditChain,
  type AuditLogEntry,
} from '@friday/shared';
import type { DataStore } from '../db/store.js';

const GENESIS_PREV_HASH = '0'.repeat(64);

export class AuditService {
  constructor(private readonly store: DataStore) {}

  async record(
    userId: string,
    event: string,
    details: Record<string, unknown> = {}
  ): Promise<AuditLogEntry> {
    const prev = await this.store.getLastAuditEntry(userId);
    const prevHash = prev ? prev.hash : GENESIS_PREV_HASH;
    const id = randomUUID();
    const createdAt = new Date().toISOString();
    const hash = await computeAuditEntryHash(prevHash, {
      id,
      userId,
      event,
      details,
      createdAt,
    });

    const entry: AuditLogEntry = {
      id,
      userId,
      event,
      details,
      createdAt,
      prevHash,
      hash,
    };

    await this.store.appendAuditEntry(entry);
    return entry;
  }

  async list(userId: string): Promise<AuditLogEntry[]> {
    return this.store.listAuditEntries(userId);
  }

  async verify(userId: string) {
    const entries = await this.store.listAuditEntries(userId);
    return verifyAuditChain(entries, GENESIS_PREV_HASH);
  }
}
