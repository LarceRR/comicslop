import { ConflictException, UnauthorizedException } from '@nestjs/common';
import type { ConfigService } from '@nestjs/config';
import type { Pool } from 'pg';
import { SocialConnectionsService } from './social-connections.service';

describe('SocialConnectionsService security boundaries', () => {
  const config = { get: (key: string) => key === 'TOKEN_ENCRYPTION_KEY' ? Buffer.alloc(32, 7).toString('base64') : undefined };

  it.each(['connected', 'needs_reauth', 'error'])(
    'requires explicit replacement when an existing %s connection is present',
    async (status) => {
      const database = { query: jest.fn().mockResolvedValue({ rows: [{ status }] }) };
      const service = new SocialConnectionsService(database as unknown as Pool, config as unknown as ConfigService);
      await expect(service.startOAuth('instagram', 'owner-session-hash', false)).rejects.toBeInstanceOf(ConflictException);
      expect(database.query).toHaveBeenCalledTimes(1);
    },
  );

  it('rejects OAuth state replay or a callback from another owner session before calling a provider', async () => {
    const database = { query: jest.fn().mockResolvedValue({ rows: [] }) };
    const service = new SocialConnectionsService(database as unknown as Pool, config as unknown as ConfigService);
    await expect(service.completeOAuth('vk', 'different-session-hash', 'authorization-code', 'used-state'))
      .rejects.toBeInstanceOf(UnauthorizedException);
    expect(database.query).toHaveBeenCalledTimes(1);
    expect(database.query.mock.calls[0]?.[0]).toContain('owner_session_hash = $3');
  });

  it('rejects unsupported provider names before touching the database', async () => {
    const database = { query: jest.fn() };
    const service = new SocialConnectionsService(database as unknown as Pool, config as unknown as ConfigService);
    await expect(service.startOAuth('facebook' as never, 'owner-session-hash', false)).rejects.toThrow();
    expect(database.query).not.toHaveBeenCalled();
  });
});
