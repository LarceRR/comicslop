import { Inject, Injectable } from '@nestjs/common';
import type { Pool } from 'pg';
import type Redis from 'ioredis';
import { DATABASE_POOL } from '../infrastructure/database/database.constants';
import { REDIS_CLIENT } from '../infrastructure/redis/redis.constants';

export type DependencyStatus = 'ok' | 'unavailable';

export interface ReadinessResult {
  status: 'ok' | 'degraded';
  checks: {
    database: DependencyStatus;
    redis: DependencyStatus;
  };
  checkedAt: string;
}

@Injectable()
export class HealthService {
  private static readonly CHECK_TIMEOUT_MS = 1_500;

  constructor(
    @Inject(DATABASE_POOL) private readonly database: Pool,
    @Inject(REDIS_CLIENT) private readonly redis: Redis,
  ) {}

  async readiness(): Promise<ReadinessResult> {
    const [database, redis] = await Promise.all([
      this.check(() => this.database.query('SELECT 1')),
      this.check(() => this.redis.ping()),
    ]);

    const ready = database === 'ok' && redis === 'ok';

    return {
      status: ready ? 'ok' : 'degraded',
      checks: { database, redis },
      checkedAt: new Date().toISOString(),
    };
  }

  private async check(operation: () => Promise<unknown>): Promise<DependencyStatus> {
    let timeout: NodeJS.Timeout | undefined;

    try {
      await Promise.race([
        operation(),
        new Promise<never>((_, reject) => {
          timeout = setTimeout(
            () => reject(new Error('Dependency check timed out')),
            HealthService.CHECK_TIMEOUT_MS,
          );
          timeout.unref();
        }),
      ]);

      return 'ok';
    } catch {
      return 'unavailable';
    } finally {
      if (timeout) {
        clearTimeout(timeout);
      }
    }
  }
}
