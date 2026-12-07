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
});
