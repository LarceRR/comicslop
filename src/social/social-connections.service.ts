import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
  ServiceUnavailableException,
  UnauthorizedException,
  Inject,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { randomBytes } from 'node:crypto';
import type { Pool } from 'pg';
import { DATABASE_POOL } from '../infrastructure/database/database.constants';
import { decryptJson, encryptJson, hashOpaqueToken } from '../security/crypto';
import type { EncryptedPayload } from '../security/crypto';

export type SocialProvider = 'vk' | 'instagram';
export interface SocialCredentials {
  accessToken: string;
  refreshToken?: string;
  tokenType: 'user' | 'instagram' | 'business_system_user';
  externalId?: string;
  systemUserId?: string;
  clientBusinessId?: string;
}
export interface SocialConnectionSummary {
  provider: SocialProvider;
  externalId: string;
  displayName: string;
  scopes: string[];
  status: string;
  tokenExpiresAt: string | null;
  connectedAt: string;
  lastValidatedAt: string | null;
}
interface OAuthStateRow {
  replace_existing: boolean;
}
interface VkTokenResponse {
  access_token?: string;
  user_id?: number;
  expires_in?: number;
  error?: string;
  error_description?: string;
}
interface MetaTokenResponse {
  access_token?: string;
  expires_in?: number;
  token_type?: string;
  error?: { message?: string; type?: string; code?: number };
}
interface MetaSystemUser {
  id?: string;
  client_business_id?: string;
}
interface MetaInstagramAccount {
  id?: string;
  username?: string;
}
interface MetaAssignedInstagramAccounts {
  data?: MetaInstagramAccount[];
}
interface MetaDebugTokenResponse {
  data?: { is_valid?: boolean; scopes?: string[] };
}
interface VkGroup {
  id?: number;
  name?: string;
}
interface VkGroupsResponse {
  response?: VkGroup[];
  error?: { error_code?: number; error_msg?: string };
}

function required(config: ConfigService, name: string): string {
  const value = config.get<string>(name);
  if (!value) throw new ServiceUnavailableException('Social provider is not configured: ' + name);
  return value;
}

async function parseJson<T>(response: Response): Promise<T> {
  const raw: unknown = await response.json();
  if (!response.ok) {
    const message =
      typeof raw === 'object' &&
      raw !== null &&
      'error_description' in raw &&
      typeof raw.error_description === 'string'
        ? raw.error_description
        : typeof raw === 'object' && raw !== null && 'error' in raw && typeof raw.error === 'string'
          ? raw.error
          : 'Social provider request failed';
    throw new BadRequestException(message);
  }
  return raw as T;
}

async function parseMetaJson<T>(response: Response): Promise<T> {
  const raw: unknown = await response.json().catch(() => null);
  const isObject = typeof raw === 'object' && raw !== null;
  const providerError = isObject && 'error' in raw ? raw.error : undefined;
  if (!response.ok || providerError) {
    const message =
      typeof providerError === 'object' &&
      providerError !== null &&
      'message' in providerError &&
      typeof providerError.message === 'string'
        ? providerError.message
        : isObject && 'error_description' in raw && typeof raw.error_description === 'string'
          ? raw.error_description
          : 'Meta OAuth or Graph API request failed';
    throw new BadRequestException(message);
  }
  if (!isObject) throw new BadRequestException('Meta returned an invalid JSON response');
  return raw as T;
}

@Injectable()
export class SocialConnectionsService {
  constructor(
    @Inject(DATABASE_POOL) private readonly database: Pool,
    @Inject(ConfigService) private readonly config: ConfigService,
  ) {}

  async startOAuth(provider: SocialProvider, sessionHash: string, replaceExisting: boolean) {
    this.assertProvider(provider);
    const current = await this.database.query<{ status: string }>(
      'SELECT status FROM social_connections WHERE provider = $1',
      [provider],
    );
    if (current.rows[0] && current.rows[0].status !== 'disconnected' && !replaceExisting) {
      throw new ConflictException(
        'A connection already exists. Confirm replacement explicitly to continue.',
      );
    }
    if (!this.config.get<string>('TOKEN_ENCRYPTION_KEY')) {
      throw new ServiceUnavailableException(
        'Set TOKEN_ENCRYPTION_KEY before connecting social accounts',
      );
    }
    if (provider === 'vk') {
      required(this.config, 'VK_APP_ID');
      required(this.config, 'VK_APP_SECRET');
      required(this.config, 'VK_REDIRECT_URI');
      required(this.config, 'VK_GROUP_ID');
    } else {
      required(this.config, 'META_APP_ID');
      required(this.config, 'META_APP_SECRET');
      required(this.config, 'META_LOGIN_CONFIG_ID');
      required(this.config, 'INSTAGRAM_REDIRECT_URI');
    }

    const state = randomBytes(32).toString('base64url');
    await this.database.query(
      "INSERT INTO oauth_states (state_hash, provider, owner_session_hash, expires_at, replace_existing) VALUES ($1, $2, $3, now() + interval '10 minutes', $4)",
      [hashOpaqueToken(state), provider, sessionHash, replaceExisting],
    );
    return {
      authorizationUrl:
        provider === 'instagram'
          ? this.instagramAuthorizationUrl(state)
          : this.vkAuthorizationUrl(state),
      expiresInSeconds: 600,
    };
  }

  async completeOAuth(provider: SocialProvider, sessionHash: string, code: string, state: string) {
    this.assertProvider(provider);
    if (!code || code.length > 4096 || !state || state.length > 256) {
      throw new BadRequestException('OAuth callback is missing code or state');
    }
    const consumed = await this.database.query<OAuthStateRow>(
      'UPDATE oauth_states SET consumed_at = now() WHERE state_hash = $1 AND provider = $2 AND owner_session_hash = $3 AND consumed_at IS NULL AND expires_at > now() RETURNING replace_existing',
      [hashOpaqueToken(state), provider, sessionHash],
    );
    const stateRow = consumed.rows[0];
    if (!stateRow)
      throw new UnauthorizedException('OAuth state is invalid, expired, or already used');

    const account =
      provider === 'instagram'
        ? await this.exchangeInstagramCode(code)
        : await this.exchangeVkCode(code);
    const encrypted = encryptJson(
      account.credentials,
      this.config.get<string>('TOKEN_ENCRYPTION_KEY'),
    );
    const saved = await this.database.query<{
      provider: SocialProvider;
      external_id: string;
      display_name: string;
      granted_scopes: string[];
      status: string;
      token_expires_at: Date | null;
      connected_at: Date;
      last_validated_at: Date | null;
    }>(
      "INSERT INTO social_connections (provider, external_id, display_name, granted_scopes, encrypted_credentials, token_expires_at, status, connected_at, updated_at) VALUES ($1, $2, $3, $4, $5::jsonb, $6, 'connected', now(), now()) " +
        "ON CONFLICT (provider) DO UPDATE SET external_id = EXCLUDED.external_id, display_name = EXCLUDED.display_name, granted_scopes = EXCLUDED.granted_scopes, encrypted_credentials = EXCLUDED.encrypted_credentials, token_expires_at = EXCLUDED.token_expires_at, status = 'connected', connected_at = now(), last_validated_at = now(), updated_at = now() " +
        "WHERE social_connections.status = 'disconnected' OR $7::boolean " +
        'RETURNING provider, external_id, display_name, granted_scopes, status, token_expires_at, connected_at, last_validated_at',
      [
        provider,
        account.externalId,
        account.displayName,
        account.scopes,
        JSON.stringify(encrypted),
        account.expiresAt,
        stateRow.replace_existing,
      ],
    );
    const connection = saved.rows[0];
    if (!connection)
      throw new ConflictException(
        'An active connection already exists; explicitly confirm replacement first',
      );
    await this.database.query(
      'INSERT INTO audit_events (event_type, subject_type, subject_id, metadata) VALUES ($1, $2, $3, $4::jsonb)',
      [
        'social.connected',
        'social_connection',
        provider,
        JSON.stringify({
          externalId: account.externalId,
          scopes: account.scopes,
        }),
      ],
    );
    return this.toSummary(connection);
  }

  async listConnections(): Promise<SocialConnectionSummary[]> {
    const result = await this.database.query<{
      provider: SocialProvider;
      external_id: string;
      display_name: string;
      granted_scopes: string[];
      status: string;
      token_expires_at: Date | null;
      connected_at: Date;
      last_validated_at: Date | null;
    }>(
      'SELECT provider, external_id, display_name, granted_scopes, status, token_expires_at, connected_at, last_validated_at FROM social_connections ORDER BY provider',
    );
    return result.rows.map((row) => this.toSummary(row));
  }

  async getCredentials(provider: SocialProvider): Promise<SocialCredentials> {
    const result = await this.database.query<{
      encrypted_credentials: EncryptedPayload;
      token_expires_at: Date | null;
      status: string;
      external_id: string;
    }>(
      'SELECT encrypted_credentials, token_expires_at, status, external_id FROM social_connections WHERE provider = $1',
      [provider],
    );
    const connection = result.rows[0];
    if (!connection || connection.status !== 'connected') {
      throw new UnauthorizedException(
        'The ' + provider + ' destination is not connected; reconnect it before publishing',
      );
    }
    const credentials = decryptJson<SocialCredentials>(
      connection.encrypted_credentials,
      this.config.get<string>('TOKEN_ENCRYPTION_KEY'),
    );
    if (
      connection.token_expires_at &&
      connection.token_expires_at.getTime() < Date.now() + 5 * 60_000
    ) {
      await this.markNeedsReauth(
        provider,
        provider === 'instagram'
          ? 'Meta Business Integration System User token expired'
          : 'VK access token expired',
      );
      throw new UnauthorizedException(
        provider === 'instagram'
          ? 'Instagram authorization expired; reconnect the destination'
          : 'VK authorization expired; reconnect the destination',
      );
    }
    return { ...credentials, externalId: connection.external_id };
  }

  async disconnect(provider: SocialProvider): Promise<void> {
    this.assertProvider(provider);
    const result = await this.database.query(
      "UPDATE social_connections SET status = 'disconnected', encrypted_credentials = '{}'::jsonb, updated_at = now() WHERE provider = $1",
      [provider],
    );
    if (!result.rowCount) throw new NotFoundException('No connection exists for ' + provider);
    await this.database.query(
      'INSERT INTO audit_events (event_type, subject_type, subject_id) VALUES ($1, $2, $3)',
      ['social.disconnected', 'social_connection', provider],
    );
  }

  async markNeedsReauth(provider: SocialProvider, reason: string): Promise<void> {
    await this.database.query(
      "UPDATE social_connections SET status = 'needs_reauth', updated_at = now() WHERE provider = $1",
      [provider],
    );
    await this.database.query(
      'INSERT INTO audit_events (event_type, subject_type, subject_id, metadata) VALUES ($1, $2, $3, $4::jsonb)',
      ['social.needs_reauth', 'social_connection', provider, JSON.stringify({ reason })],
    );
  }

  private assertProvider(provider: string): asserts provider is SocialProvider {
    if (provider !== 'vk' && provider !== 'instagram') {
      throw new BadRequestException('Supported providers are vk and instagram');
    }
  }

  private instagramAuthorizationUrl(state: string): string {
    const url = new URL('https://www.facebook.com/dialog/oauth');
    url.searchParams.set('client_id', required(this.config, 'META_APP_ID'));
    url.searchParams.set('config_id', required(this.config, 'META_LOGIN_CONFIG_ID'));
    url.searchParams.set('display', 'popup');
    url.searchParams.set('override_default_response_type', 'true');
    url.searchParams.set('redirect_uri', required(this.config, 'INSTAGRAM_REDIRECT_URI'));
    url.searchParams.set('response_type', 'code');
    url.searchParams.set('state', state);
    url.searchParams.set('prompt', 'login');
    return url.toString();
  }

  private vkAuthorizationUrl(state: string): string {
    const url = new URL('https://oauth.vk.com/authorize');
    url.searchParams.set('client_id', required(this.config, 'VK_APP_ID'));
    url.searchParams.set('redirect_uri', required(this.config, 'VK_REDIRECT_URI'));
    url.searchParams.set('response_type', 'code');
    url.searchParams.set('scope', 'photos,wall,groups,offline');
    url.searchParams.set('state', state);
    return url.toString();
  }

  private async exchangeInstagramCode(code: string) {
    const version = this.config.get<string>('META_GRAPH_API_VERSION', 'v27.0');
    const tokenUrl = new URL('https://graph.facebook.com/' + version + '/oauth/access_token');
    tokenUrl.searchParams.set('client_id', required(this.config, 'META_APP_ID'));
    tokenUrl.searchParams.set('client_secret', required(this.config, 'META_APP_SECRET'));
    tokenUrl.searchParams.set('redirect_uri', required(this.config, 'INSTAGRAM_REDIRECT_URI'));
    tokenUrl.searchParams.set('code', code);

    const token = await parseMetaJson<MetaTokenResponse>(
      await fetch(tokenUrl, {
        method: 'GET',
        signal: AbortSignal.timeout(15_000),
      }),
    );
    if (!token.access_token) {
      throw new BadRequestException(
        'Meta did not return a Business Integration System User access token',
      );
    }

    const accessToken = token.access_token;
    const systemUserUrl = new URL('https://graph.facebook.com/' + version + '/me');
    systemUserUrl.searchParams.set('fields', 'id,client_business_id');
    systemUserUrl.searchParams.set('access_token', accessToken);
    const systemUser = await parseMetaJson<MetaSystemUser>(
      await fetch(systemUserUrl, {
        signal: AbortSignal.timeout(15_000),
      }),
    );
    if (!systemUser.id) {
      throw new BadRequestException('Meta did not identify the Business Integration System User');
    }

    const accountsUrl = new URL(
      'https://graph.facebook.com/' +
        version +
        '/' +
        encodeURIComponent(systemUser.id) +
        '/assigned_instagram_accounts',
    );
    accountsUrl.searchParams.set('fields', 'id,username');
    accountsUrl.searchParams.set('access_token', accessToken);
    const assigned = await parseMetaJson<MetaAssignedInstagramAccounts>(
      await fetch(accountsUrl, {
        signal: AbortSignal.timeout(15_000),
      }),
    );
    const accounts = assigned.data ?? [];
    if (accounts.length === 0) {
      throw new BadRequestException(
        'No Instagram account is assigned to this Unified Login configuration. Select the professional Instagram account in Meta and reconnect.',
      );
    }
    if (accounts.length > 1) {
      throw new BadRequestException(
        'More than one Instagram account is assigned. Comicslop is configured for one destination; leave exactly one account in the Meta configuration.',
      );
    }
    const account = accounts[0];
    if (!account?.id) {
      throw new BadRequestException('Meta returned an Instagram account without an ID');
    }

    const scopes = (await this.inspectInstagramTokenScopes(accessToken, version)) ?? [];

    return {
      externalId: account.id,
      displayName: account.username ? '@' + account.username : 'Instagram ' + account.id,
      scopes,
      expiresAt:
        typeof token.expires_in === 'number' && token.expires_in > 0
          ? new Date(Date.now() + token.expires_in * 1000)
          : null,
      credentials: {
        accessToken,
        tokenType: 'business_system_user' as const,
        systemUserId: systemUser.id,
        clientBusinessId: systemUser.client_business_id,
      },
    };
  }

  private async inspectInstagramTokenScopes(
    accessToken: string,
    version: string,
  ): Promise<string[] | null> {
    // Meta's debug_token endpoint reports permissions on the token itself.
    // If introspection is unavailable for this token type, do not fabricate scopes.
    try {
      const appAccessToken =
        required(this.config, 'META_APP_ID') + '|' + required(this.config, 'META_APP_SECRET');
      const url = new URL('https://graph.facebook.com/' + version + '/debug_token');
      url.searchParams.set('input_token', accessToken);
      url.searchParams.set('access_token', appAccessToken);
      const result = await parseMetaJson<MetaDebugTokenResponse>(
        await fetch(url, {
          signal: AbortSignal.timeout(15_000),
        }),
      );
      if (result.data?.is_valid !== true || !Array.isArray(result.data.scopes)) return null;
      return [
        ...new Set(
          result.data.scopes.filter((scope): scope is string => typeof scope === 'string'),
        ),
      ].sort();
    } catch {
      return null;
    }
  }

  async refreshInstagramPermissions() {
    const connection = await this.database.query<{
      encrypted_credentials: EncryptedPayload;
      status: string;
    }>('SELECT encrypted_credentials, status FROM social_connections WHERE provider = $1', [
      'instagram',
    ]);
    const row = connection.rows[0];
    if (!row || row.status !== 'connected') {
      throw new UnauthorizedException('Instagram is not connected');
    }
    const credentials = decryptJson<SocialCredentials>(
      row.encrypted_credentials,
      this.config.get<string>('TOKEN_ENCRYPTION_KEY'),
    );
    const scopes = await this.inspectInstagramTokenScopes(
      credentials.accessToken,
      this.config.get<string>('META_GRAPH_API_VERSION', 'v27.0'),
    );
    if (scopes === null) {
      throw new ServiceUnavailableException(
        'Meta did not return token permissions. The saved connection was left unchanged.',
      );
    }
    const updated = await this.database.query(
      'UPDATE social_connections SET granted_scopes = $1, last_validated_at = now(), updated_at = now() WHERE provider = $2',
      [scopes, 'instagram'],
    );
    if (!updated.rowCount)
      throw new NotFoundException('Instagram connection disappeared while refreshing permissions');
    return { scopes, refreshedAt: new Date().toISOString() };
  }

  private async exchangeVkCode(code: string) {
    const tokenUrl = new URL('https://oauth.vk.com/access_token');
    tokenUrl.searchParams.set('client_id', required(this.config, 'VK_APP_ID'));
    tokenUrl.searchParams.set('client_secret', required(this.config, 'VK_APP_SECRET'));
    tokenUrl.searchParams.set('redirect_uri', required(this.config, 'VK_REDIRECT_URI'));
    tokenUrl.searchParams.set('code', code);
    const token = await parseJson<VkTokenResponse>(
      await fetch(tokenUrl, { signal: AbortSignal.timeout(15_000) }),
    );
    if (!token.access_token) {
      throw new BadRequestException(
        token.error_description ?? token.error ?? 'VK did not return an access token',
      );
    }
    const groupId = required(this.config, 'VK_GROUP_ID');
    if (!/^\d+$/.test(groupId))
      throw new ServiceUnavailableException('VK_GROUP_ID must be a numeric community ID');
    const apiVersion = this.config.get<string>('VK_API_VERSION', '5.199');
    const groupUrl = new URL('https://api.vk.com/method/groups.getById');
    groupUrl.searchParams.set('group_ids', groupId);
    groupUrl.searchParams.set('access_token', token.access_token);
    groupUrl.searchParams.set('v', apiVersion);
    const groupResult = await parseJson<VkGroupsResponse>(
      await fetch(groupUrl, { signal: AbortSignal.timeout(15_000) }),
    );
    const group = groupResult.response?.[0];
    if (!group?.id)
      throw new BadRequestException(
        groupResult.error?.error_msg ?? 'Unable to verify the configured VK community',
      );
    return {
      externalId: String(group.id),
      displayName: group.name ?? 'VK community ' + String(group.id),
      scopes: ['photos', 'wall', 'groups'],
      expiresAt: token.expires_in ? new Date(Date.now() + token.expires_in * 1000) : null,
      credentials: { accessToken: token.access_token, tokenType: 'user' as const },
    };
  }

  private toSummary(row: {
    provider: SocialProvider;
    external_id: string;
    display_name: string;
    granted_scopes: string[];
    status: string;
    token_expires_at: Date | null;
    connected_at: Date;
    last_validated_at: Date | null;
  }): SocialConnectionSummary {
    return {
      provider: row.provider,
      externalId: row.external_id,
      displayName: row.display_name,
      scopes: row.granted_scopes,
      status: row.status,
      tokenExpiresAt: row.token_expires_at?.toISOString() ?? null,
      connectedAt: row.connected_at.toISOString(),
      lastValidatedAt: row.last_validated_at?.toISOString() ?? null,
    };
  }
}
