import type { Pool } from 'pg';
import type Redis from 'ioredis';

export type DependencyStatus = 'ok' | 'unavailable';

export interface ReadinessResult {
  status: 'ok' | 'degraded';
  checks: {
    database: DependencyStatus;
    redis: DependencyStatus;
  };
  checkedAt: string;
}

export class HealthService {
  private static readonly CHECK_TIMEOUT_MS = 1_500;

  constructor(
    private readonly database: Pool,
    private readonly redis: Redis,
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
