import {
  createHash,
  createCipheriv,
  createDecipheriv,
  randomBytes,
  scryptSync,
  timingSafeEqual,
} from 'node:crypto';

export interface EncryptedPayload {
  version: 1;
  algorithm: 'aes-256-gcm';
  iv: string;
  tag: string;
  ciphertext: string;
}

export function hashOpaqueToken(token: string): string {
  return createHash('sha256').update(token).digest('hex');
}

export function verifyPassword(password: string, encoded: string): boolean {
  const [algorithm, saltValue, digestValue] = encoded.split('$');
  if (algorithm !== 'scrypt' || !saltValue || !digestValue) return false;

  try {
    const salt = Buffer.from(saltValue, 'base64url');
    const expected = Buffer.from(digestValue, 'base64url');
    if (salt.length < 16 || expected.length < 32 || expected.length > 128) return false;
    const actual = scryptSync(password, salt, expected.length);
    return timingSafeEqual(actual, expected);
  } catch {
    return false;
  }
}

export function makePasswordHash(password: string, salt = randomBytes(16)): string {
  const digest = scryptSync(password, salt, 64);
  return 'scrypt$' + salt.toString('base64url') + '$' + digest.toString('base64url');
}

function encryptionKey(encoded: string | undefined): Buffer {
  if (!encoded) throw new Error('TOKEN_ENCRYPTION_KEY is required to store social credentials');
  const key = Buffer.from(encoded, 'base64');
  if (key.length !== 32)
    throw new Error('TOKEN_ENCRYPTION_KEY must be a base64-encoded 32-byte key');
  return key;
}

export function encryptJson(value: unknown, encodedKey: string | undefined): EncryptedPayload {
  const key = encryptionKey(encodedKey);
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', key, iv);
  const ciphertext = Buffer.concat([cipher.update(JSON.stringify(value), 'utf8'), cipher.final()]);
  return {
    version: 1,
    algorithm: 'aes-256-gcm',
    iv: iv.toString('base64url'),
    tag: cipher.getAuthTag().toString('base64url'),
    ciphertext: ciphertext.toString('base64url'),
  };
}

export function decryptJson<T>(payload: EncryptedPayload, encodedKey: string | undefined): T {
  if (payload.version !== 1 || payload.algorithm !== 'aes-256-gcm') {
    throw new Error('Unsupported encrypted credential format');
  }
  const decipher = createDecipheriv(
    'aes-256-gcm',
    encryptionKey(encodedKey),
    Buffer.from(payload.iv, 'base64url'),
  );
  decipher.setAuthTag(Buffer.from(payload.tag, 'base64url'));
  const plaintext = Buffer.concat([
    decipher.update(Buffer.from(payload.ciphertext, 'base64url')),
    decipher.final(),
  ]).toString('utf8');
  return JSON.parse(plaintext) as T;
}
