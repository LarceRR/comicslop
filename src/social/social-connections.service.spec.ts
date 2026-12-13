import { ConflictException, UnauthorizedException } from '@nestjs/common';
import type { ConfigService } from '@nestjs/config';
import type { Pool } from 'pg';
import { SocialConnectionsService } from './social-connections.service';

describe('SocialConnectionsService security boundaries', () => {
  const config = {
    get: (key: string) =>
      key === 'TOKEN_ENCRYPTION_KEY' ? Buffer.alloc(32, 7).toString('base64') : undefined,
  };

  it.each(['connected', 'needs_reauth', 'error'])(
    'requires explicit replacement when an existing %s connection is present',
    async (status) => {
      const database = { query: jest.fn().mockResolvedValue({ rows: [{ status }] }) };
      const service = new SocialConnectionsService(
        database as unknown as Pool,
        config as unknown as ConfigService,
      );
      await expect(
        service.startOAuth('instagram', 'owner-session-hash', false),
      ).rejects.toBeInstanceOf(ConflictException);
      expect(database.query).toHaveBeenCalledTimes(1);
    },
  );

  it('starts Instagram Unified Login with the saved Meta configuration ID and exact callback', async () => {
    const values: Record<string, string> = {
      TOKEN_ENCRYPTION_KEY: Buffer.alloc(32, 7).toString('base64'),
      META_APP_ID: '4825108234481265',
      META_APP_SECRET: 'test-meta-secret',
      META_LOGIN_CONFIG_ID: '1161482583177982',
      INSTAGRAM_REDIRECT_URI:
        'https://mpeg-clearly-lime-caps.trycloudflare.com/api/v1/connections/instagram/oauth/callback',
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

  it('exchanges Unified Login code, resolves the assigned Instagram account, and stores the token encrypted', async () => {
    const values: Record<string, string> = {
      TOKEN_ENCRYPTION_KEY: Buffer.alloc(32, 7).toString('base64'),
      META_APP_ID: '4825108234481265',
      META_APP_SECRET: 'test-meta-secret',
      META_LOGIN_CONFIG_ID: '1161482583177982',
      INSTAGRAM_REDIRECT_URI:
        'https://oauth.example.test/api/v1/connections/instagram/oauth/callback',
      META_GRAPH_API_VERSION: 'v27.0',
    };
    const savedAt = new Date('2026-12-11T08:00:00.000Z');
    const database = {
      query: jest
        .fn()
        .mockResolvedValueOnce({ rows: [{ replace_existing: false }] })
        .mockResolvedValueOnce({
          rows: [
            {
              provider: 'instagram',
              external_id: '17841400000000000',
              display_name: '@comicslop',
              granted_scopes: ['instagram_basic', 'instagram_content_publish', 'instagram_manage_insights'],
              status: 'connected',
              token_expires_at: null,
              connected_at: savedAt,
              last_validated_at: savedAt,
            },
          ],
        })
        .mockResolvedValueOnce({ rows: [], rowCount: 1 }),
    };
    const fetchMock = jest.spyOn(global, 'fetch');
    fetchMock
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            access_token: 'business-system-user-token',
            token_type: 'bearer',
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        ),
      )
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            id: 'system-user-123',
            client_business_id: 'business-456',
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        ),
      )
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            data: [{ id: '17841400000000000', username: 'comicslop' }],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        ),
      )
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            data: {
              is_valid: true,
              scopes: ['instagram_basic', 'instagram_content_publish', 'instagram_manage_insights'],
            },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        ),
      );

    const service = new SocialConnectionsService(
      database as unknown as Pool,
      { get: (key: string) => values[key] } as unknown as ConfigService,
    );
    const result = await service.completeOAuth(
      'instagram',
      'owner-session-hash',
      'single-use-oauth-code',
      'single-use-state',
    );

    expect(result).toMatchObject({
      provider: 'instagram',
      externalId: '17841400000000000',
      displayName: '@comicslop',
      status: 'connected',
      tokenExpiresAt: null,
    });
    expect(fetchMock).toHaveBeenCalledTimes(4);
    const tokenUrl = new URL(String(fetchMock.mock.calls[0]?.[0]));
    expect(tokenUrl.origin).toBe('https://graph.facebook.com');
    expect(tokenUrl.pathname).toBe('/v27.0/oauth/access_token');
    expect(tokenUrl.searchParams.get('client_id')).toBe('4825108234481265');
    expect(tokenUrl.searchParams.get('code')).toBe('single-use-oauth-code');
    expect(String(fetchMock.mock.calls[1]?.[0])).toContain('/v27.0/me?');
    expect(String(fetchMock.mock.calls[2]?.[0])).toContain(
      '/v27.0/system-user-123/assigned_instagram_accounts?',
    );
    expect(String(fetchMock.mock.calls[3]?.[0])).toContain('/v27.0/debug_token?');
    expect(result.scopes).toContain('instagram_manage_insights');
    const insertCall = database.query.mock.calls[1];
    expect(String(insertCall?.[0])).toContain('encrypted_credentials');
    expect(String(insertCall?.[4] ?? '')).not.toContain('business-system-user-token');
    expect(JSON.stringify(insertCall)).not.toContain('business-system-user-token');
  });

  it('rejects OAuth state replay or a callback from another owner session before calling a provider', async () => {
    const database = { query: jest.fn().mockResolvedValue({ rows: [] }) };
    const service = new SocialConnectionsService(
      database as unknown as Pool,
      config as unknown as ConfigService,
    );
    await expect(
      service.completeOAuth('vk', 'different-session-hash', 'authorization-code', 'used-state'),
    ).rejects.toBeInstanceOf(UnauthorizedException);
    expect(database.query).toHaveBeenCalledTimes(1);
    expect(database.query.mock.calls[0]?.[0]).toContain('owner_session_hash = $3');
  });

  it('rejects unsupported provider names before touching the database', async () => {
    const database = { query: jest.fn() };
    const service = new SocialConnectionsService(
      database as unknown as Pool,
      config as unknown as ConfigService,
    );
    await expect(
      service.startOAuth('facebook' as never, 'owner-session-hash', false),
    ).rejects.toThrow();
    expect(database.query).not.toHaveBeenCalled();
  });
});
