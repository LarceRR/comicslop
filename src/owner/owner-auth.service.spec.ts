import { UnauthorizedException } from '@nestjs/common';
import type { ConfigService } from '@nestjs/config';
import type { Pool } from 'pg';
import { makePasswordHash } from '../security/crypto';
import { OwnerAuthService } from './owner-auth.service';

describe('OwnerAuthService', () => {
  it('creates a database session from a valid owner password without storing the raw token', async () => {
    const passwordHash = makePasswordHash('owner-secret-password');
    const database = {
      query: jest.fn().mockResolvedValue({
        rows: [{ expires_at: new Date('2027-01-01T00:00:00.000Z') }],
      }),
    };
    const config = {
      get: (key: string, fallback?: unknown) => {
        if (key === 'OWNER_PASSWORD_HASH') return passwordHash;
        if (key === 'OWNER_SESSION_TTL_HOURS') return 168;
        return fallback;
      },
    };
    const service = new OwnerAuthService(
      database as unknown as Pool,
      config as unknown as ConfigService,
    );

    const result = await service.createSession('owner-secret-password');
    expect(result.token).toBeTruthy();
    expect(result.expiresAt).toBe('2027-01-01T00:00:00.000Z');
    const values = database.query.mock.calls[0]?.[1] as unknown[];
    expect(values[0]).not.toBe(result.token);
    expect(String(values[0])).toHaveLength(64);
  });

  it('rejects a wrong password without opening a session', async () => {
    const database = { query: jest.fn() };
    const config = {
      get: (key: string) =>
        key === 'OWNER_PASSWORD_HASH' ? makePasswordHash('right-password') : undefined,
    };
    const service = new OwnerAuthService(
      database as unknown as Pool,
      config as unknown as ConfigService,
    );

    await expect(service.createSession('wrong-password')).rejects.toBeInstanceOf(
      UnauthorizedException,
    );
    expect(database.query).not.toHaveBeenCalled();
  });
});
