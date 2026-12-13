import { decryptJson, encryptJson, makePasswordHash, verifyPassword } from './crypto';

describe('security helpers', () => {
  it('verifies owner password hashes without storing the password', () => {
    const encoded = makePasswordHash('correct horse battery staple');
    expect(verifyPassword('correct horse battery staple', encoded)).toBe(true);
    expect(verifyPassword('wrong password', encoded)).toBe(false);
  });

  it('encrypts credentials with authenticated encryption', () => {
    const key = Buffer.alloc(32, 7).toString('base64');
    const payload = encryptJson({ accessToken: 'secret-token' }, key);
    expect(payload.ciphertext).not.toContain('secret-token');
    expect(decryptJson<{ accessToken: string }>(payload, key)).toEqual({
      accessToken: 'secret-token',
    });
    expect(() => decryptJson(payload, Buffer.alloc(32, 8).toString('base64'))).toThrow();
  });
  it('supports authenticated credential re-encryption during key rotation', () => {
    const oldKey = Buffer.alloc(32, 1).toString('base64');
    const newKey = Buffer.alloc(32, 2).toString('base64');
    const original = encryptJson({ accessToken: 'provider-secret' }, oldKey);
    const rotated = encryptJson(decryptJson<{ accessToken: string }>(original, oldKey), newKey);
    expect(decryptJson<{ accessToken: string }>(rotated, newKey)).toEqual({
      accessToken: 'provider-secret',
    });
    expect(JSON.stringify(rotated)).not.toContain('provider-secret');
    expect(() => decryptJson(rotated, oldKey)).toThrow();
  });
});
