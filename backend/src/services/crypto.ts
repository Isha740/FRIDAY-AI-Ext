import { createCipheriv, createDecipheriv, createHash, randomBytes } from 'node:crypto';
import { SignJWT, jwtVerify } from 'jose';

export interface SessionJwtPayload {
  sid: string;
  sub: string;
  did: string;
}

function getMasterKeyBuffer(base64Key: string): Buffer {
  const buf = Buffer.from(base64Key, 'base64');
  if (buf.length === 32) return buf;
  return createHash('sha256').update(base64Key).digest();
}

export function encryptBackendSecret(plaintext: string, masterKeyBase64: string): string {
  const key = getMasterKeyBuffer(masterKeyBase64);
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', key, iv);
  const encrypted = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `${iv.toString('base64')}.${tag.toString('base64')}.${encrypted.toString('base64')}`;
}

export function decryptBackendSecret(payload: string, masterKeyBase64: string): string {
  const parts = payload.split('.');
  if (parts.length !== 3) throw new Error('Invalid encrypted secret format.');
  const [ivB64, tagB64, dataB64] = parts as [string, string, string];
  const key = getMasterKeyBuffer(masterKeyBase64);
  const decipher = createDecipheriv('aes-256-gcm', key, Buffer.from(ivB64, 'base64'));
  decipher.setAuthTag(Buffer.from(tagB64, 'base64'));
  const decrypted = Buffer.concat([
    decipher.update(Buffer.from(dataB64, 'base64')),
    decipher.final(),
  ]);
  return decrypted.toString('utf8');
}

export function hashRecoveryCode(code: string): string {
  return createHash('sha256').update(code.trim().toUpperCase()).digest('hex');
}

export async function signSessionToken(
  payload: SessionJwtPayload,
  secret: string,
  ttlMinutes: number
): Promise<string> {
  const key = new TextEncoder().encode(secret);
  return new SignJWT({ sid: payload.sid, did: payload.did })
    .setProtectedHeader({ alg: 'HS256' })
    .setSubject(payload.sub)
    .setIssuedAt()
    .setExpirationTime(`${ttlMinutes}m`)
    .sign(key);
}

export async function verifySessionToken(
  token: string,
  secret: string
): Promise<SessionJwtPayload | null> {
  try {
    const key = new TextEncoder().encode(secret);
    const { payload } = await jwtVerify(token, key);
    if (
      typeof payload.sub !== 'string' ||
      typeof payload.sid !== 'string' ||
      typeof payload.did !== 'string'
    ) {
      return null;
    }
    return {
      sub: payload.sub,
      sid: payload.sid,
      did: payload.did,
    };
  } catch {
    return null;
  }
}

/**
 * Verifies a device-binding proof signature (ECDSA P-256 SPKI base64) when provided.
 */
export async function verifyDeviceSignature(
  spkiPublicKeyBase64: string,
  message: string,
  signatureBase64: string
): Promise<boolean> {
  try {
    const spkiBytes = Buffer.from(spkiPublicKeyBase64, 'base64');
    const sigBytes = Buffer.from(signatureBase64, 'base64');
    const key = await globalThis.crypto.subtle.importKey(
      'spki',
      spkiBytes,
      { name: 'ECDSA', namedCurve: 'P-256' },
      false,
      ['verify']
    );
    return globalThis.crypto.subtle.verify(
      { name: 'ECDSA', hash: 'SHA-256' },
      key,
      sigBytes,
      new TextEncoder().encode(message)
    );
  } catch {
    return false;
  }
}
