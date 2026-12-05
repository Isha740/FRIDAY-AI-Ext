import type { AuditLogEntry } from './types.js';

const encoder = new TextEncoder();
const decoder = new TextDecoder();

export function toHex(bytes: Uint8Array): string {
  return Array.from(bytes)
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

export function toBase64(bytes: Uint8Array): string {
  if (typeof Buffer !== 'undefined') {
    return Buffer.from(bytes).toString('base64');
  }
  let binary = '';
  for (const b of bytes) binary += String.fromCharCode(b);
  return btoa(binary);
}

export function fromBase64(b64: string): Uint8Array {
  if (typeof Buffer !== 'undefined') {
    return new Uint8Array(Buffer.from(b64, 'base64'));
  }
  const binary = atob(b64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

export async function sha256Hex(input: string | Uint8Array): Promise<string> {
  const data = typeof input === 'string' ? encoder.encode(input) : input;
  const copy = new Uint8Array(data.byteLength);
  copy.set(data);
  const digest = await globalThis.crypto.subtle.digest('SHA-256', copy.buffer);
  return toHex(new Uint8Array(digest));
}

export function canonicalStringify(value: unknown): string {
  if (value === null || typeof value !== 'object') {
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return `[${value.map((v) => canonicalStringify(v)).join(',')}]`;
  }
  const obj = value as Record<string, unknown>;
  const keys = Object.keys(obj).sort();
  return `{${keys.map((k) => `${JSON.stringify(k)}:${canonicalStringify(obj[k])}`).join(',')}}`;
}

/**
 * Section 8.8: Append-only hash-chained audit log entry hash.
 */
export async function computeAuditEntryHash(
  prevHash: string,
  payload: {
    id: string;
    userId: string;
    event: string;
    details: Record<string, unknown>;
    createdAt: string;
  }
): Promise<string> {
  const material = `${prevHash}|${payload.id}|${payload.userId}|${payload.event}|${canonicalStringify(payload.details)}|${payload.createdAt}`;
  return sha256Hex(material);
}

export async function verifyAuditChain(
  entries: AuditLogEntry[],
  expectedGenesisPrevHash = '0'.repeat(64)
): Promise<{ valid: boolean; brokenAtIndex: number | null; reason?: string }> {
  let expectedPrev = expectedGenesisPrevHash;
  for (let i = 0; i < entries.length; i += 1) {
    const entry = entries[i]!;
    if (entry.prevHash !== expectedPrev) {
      return {
        valid: false,
        brokenAtIndex: i,
        reason: `prevHash mismatch at index ${i}: expected ${expectedPrev}, got ${entry.prevHash}`,
      };
    }
    const recomputed = await computeAuditEntryHash(entry.prevHash, {
      id: entry.id,
      userId: entry.userId,
      event: entry.event,
      details: entry.details,
      createdAt: entry.createdAt,
    });
    if (recomputed !== entry.hash) {
      return {
        valid: false,
        brokenAtIndex: i,
        reason: `hash mismatch at index ${i}: expected ${recomputed}, got ${entry.hash}`,
      };
    }
    expectedPrev = entry.hash;
  }
  return { valid: true, brokenAtIndex: null };
}

/**
 * Cosine similarity for speaker verification embeddings (Section 6).
 */
export function cosineSimilarity(a: number[], b: number[]): number {
  if (a.length === 0 || a.length !== b.length) return -1;
  let dot = 0;
  let normA = 0;
  let normB = 0;
  for (let i = 0; i < a.length; i += 1) {
    const x = a[i] ?? 0;
    const y = b[i] ?? 0;
    dot += x * y;
    normA += x * x;
    normB += y * y;
  }
  const denom = Math.sqrt(normA) * Math.sqrt(normB);
  if (denom === 0) return -1;
  return dot / denom;
}

export async function deriveAesGcmKey(secretBytes: Uint8Array, salt: Uint8Array): Promise<CryptoKey> {
  const secretCopy = new Uint8Array(secretBytes.byteLength);
  secretCopy.set(secretBytes);
  const saltCopy = new Uint8Array(salt.byteLength);
  saltCopy.set(salt);

  const keyMaterial = await globalThis.crypto.subtle.importKey(
    'raw',
    secretCopy.buffer,
    { name: 'HKDF' },
    false,
    ['deriveKey']
  );

  return globalThis.crypto.subtle.deriveKey(
    {
      name: 'HKDF',
      hash: 'SHA-256',
      salt: saltCopy.buffer,
      info: encoder.encode('friday-ai-vault-v1'),
    },
    keyMaterial,
    { name: 'AES-GCM', length: 256 },
    false,
    ['encrypt', 'decrypt']
  );
}

export async function encryptAesGcmJson(
  key: CryptoKey,
  value: unknown
): Promise<{ iv: string; ciphertext: string }> {
  const iv = new Uint8Array(12);
  globalThis.crypto.getRandomValues(iv);
  const plaintext = encoder.encode(JSON.stringify(value));
  const encrypted = await globalThis.crypto.subtle.encrypt(
    { name: 'AES-GCM', iv: iv.buffer },
    key,
    plaintext.buffer
  );
  return {
    iv: toBase64(iv),
    ciphertext: toBase64(new Uint8Array(encrypted)),
  };
}

export async function decryptAesGcmJson<T = unknown>(
  key: CryptoKey,
  ivBase64: string,
  ciphertextBase64: string
): Promise<T> {
  const iv = fromBase64(ivBase64);
  const ciphertext = fromBase64(ciphertextBase64);
  const ivCopy = new Uint8Array(iv.byteLength);
  ivCopy.set(iv);
  const ctCopy = new Uint8Array(ciphertext.byteLength);
  ctCopy.set(ciphertext);

  const decrypted = await globalThis.crypto.subtle.decrypt(
    { name: 'AES-GCM', iv: ivCopy.buffer },
    key,
    ctCopy.buffer
  );
  return JSON.parse(decoder.decode(decrypted)) as T;
}

export function generateRecoveryCodes(count = 8): string[] {
  const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  const codes: string[] = [];
  for (let i = 0; i < count; i += 1) {
    const bytes = new Uint8Array(10);
    globalThis.crypto.getRandomValues(bytes);
    let raw = '';
    for (const b of bytes) {
      raw += alphabet[b % alphabet.length];
    }
    codes.push(`${raw.slice(0, 5)}-${raw.slice(5, 10)}`);
  }
  return codes;
}
