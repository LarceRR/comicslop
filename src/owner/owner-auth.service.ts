import {
  Injectable,
  ServiceUnavailableException,
  UnauthorizedException,
  Inject,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { randomBytes } from 'node:crypto';
import type { Pool } from 'pg';
import { DATABASE_POOL } from '../infrastructure/database/database.constants';
import { hashOpaqueToken, verifyPassword } from '../security/crypto';

export interface OwnerSession {
  tokenHash: string;
  expiresAt: string;
}

@Injectable()
export class OwnerAuthService {
  constructor(
    @Inject(DATABASE_POOL) private readonly database: Pool,
    @Inject(ConfigService) private readonly config: ConfigService,
  ) {}

  async createSession(password: string): Promise<{ token: string; expiresAt: string }> {
    const passwordHash = this.config.get<string>('OWNER_PASSWORD_HASH');
    if (!passwordHash) {
      throw new ServiceUnavailableException(
        'Owner access is not configured. Set OWNER_PASSWORD_HASH.',
      );
    }
    if (
      typeof password !== 'string' ||
      password.length < 1 ||
      password.length > 1024 ||
      !verifyPassword(password, passwordHash)
    ) {
      throw new UnauthorizedException('Invalid owner credentials');
    }

    const token = randomBytes(32).toString('base64url');
    const tokenHash = hashOpaqueToken(token);
    const ttlHours = this.config.get<number>('OWNER_SESSION_TTL_HOURS', 24 * 7);
    const result = await this.database.query<{ expires_at: Date }>(
      "INSERT INTO owner_sessions (token_hash, expires_at) VALUES ($1, now() + ($2::text || ' hours')::interval) RETURNING expires_at",
      [tokenHash, String(ttlHours)],
    );
    const expiresAt = result.rows[0]?.expires_at;
    if (!expiresAt) throw new Error('Unable to create owner session');
    return { token, expiresAt: expiresAt.toISOString() };
  }

  async resolveSession(token: string | undefined): Promise<OwnerSession | null> {
    if (!token || token.length > 256) return null;
    const tokenHash = hashOpaqueToken(token);
    const result = await this.database.query<{ token_hash: string; expires_at: Date }>(
      'SELECT token_hash, expires_at FROM owner_sessions WHERE token_hash = $1 AND revoked_at IS NULL AND expires_at > now()',
      [tokenHash],
    );
    const session = result.rows[0];
    return session
      ? { tokenHash: session.token_hash, expiresAt: session.expires_at.toISOString() }
      : null;
  }

  async resolveSessionFromHash(tokenHash: string | undefined): Promise<string> {
    if (!tokenHash) throw new UnauthorizedException('Owner session is missing');
    const result = await this.database.query<{ expires_at: Date }>(
      'SELECT expires_at FROM owner_sessions WHERE token_hash = $1 AND revoked_at IS NULL AND expires_at > now()',
      [tokenHash],
    );
    const session = result.rows[0];
    if (!session) throw new UnauthorizedException('Owner session is missing or expired');
    return session.expires_at.toISOString();
  }

  async revokeSession(tokenHash: string): Promise<void> {
    await this.database.query(
      'UPDATE owner_sessions SET revoked_at = now() WHERE token_hash = $1 AND revoked_at IS NULL',
      [tokenHash],
    );
  }
}
