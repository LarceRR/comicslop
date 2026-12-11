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

  it('starts Instagram Unified Login with the saved Meta configuration ID and exact callback', async () => {
    const values: Record<string, string> = {
      TOKEN_ENCRYPTION_KEY: Buffer.alloc(32, 7).toString('base64'),
      META_APP_ID: '4825108234481265',
      META_APP_SECRET: 'test-meta-secret',
      META_LOGIN_CONFIG_ID: '1161482583177982',
      INSTAGRAM_REDIRECT_URI: 'https://mpeg-clearly-lime-caps.trycloudflare.com/api/v1/connections/instagram/oauth/callback',
    };
    const database = { query: jest.fn().mockResolvedValue({ rows: [] }) };
    const service = new SocialConnectionsService(
      database as unknown as Pool,
      { get: (key: string) => values[key] } as unknown as ConfigService,
    );

    const result = await service.startOAuth('instagram', 'owner-session-hash', false);
    const authorization = new URL(result.authorizationUrl);
    expect(authorization.origin).toBe('https://www.facebook.com');
    expect(authorization.pathname).toBe('/dialog/oauth');
    expect(authorization.searchParams.get('client_id')).toBe('4825108234481265');
    expect(authorization.searchParams.get('config_id')).toBe('1161482583177982');
    expect(authorization.searchParams.get('response_type')).toBe('code');
    expect(authorization.searchParams.get('redirect_uri')).toBe(values.INSTAGRAM_REDIRECT_URI);
    expect(authorization.searchParams.get('state')).toBeTruthy();
    expect(authorization.searchParams.has('scope')).toBe(false);
  });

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
