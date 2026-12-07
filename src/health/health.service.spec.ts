import type { Pool } from 'pg';
import type Redis from 'ioredis';
import { HealthService } from './health.service';

describe('HealthService', () => {
  const createService = (
    databaseQuery: jest.Mock,
    redisPing: jest.Mock,
  ): HealthService => {
    const database = { query: databaseQuery } as unknown as Pool;
    const redis = { ping: redisPing } as unknown as Redis;

    return new HealthService(database, redis);
  };

  it('reports readiness when PostgreSQL and Redis respond', async () => {
    const service = createService(
      jest.fn().mockResolvedValue({ rows: [{ '?column?': 1 }] }),
      jest.fn().mockResolvedValue('PONG'),
    );

    const result = await service.readiness();

    expect(result.status).toBe('ok');
    expect(result.checks).toEqual({ database: 'ok', redis: 'ok' });
    expect(result.checkedAt).toBeDefined();
  });

  it('reports degraded readiness when PostgreSQL is unavailable', async () => {
    const service = createService(
      jest.fn().mockRejectedValue(new Error('database connection refused')),
      jest.fn().mockResolvedValue('PONG'),
    );

    const result = await service.readiness();

    expect(result.status).toBe('degraded');
    expect(result.checks).toEqual({ database: 'unavailable', redis: 'ok' });
    expect(JSON.stringify(result)).not.toContain('connection refused');
  });

  it('reports degraded readiness when Redis is unavailable', async () => {
    const service = createService(
      jest.fn().mockResolvedValue({ rows: [] }),
      jest.fn().mockRejectedValue(new Error('redis connection refused')),
    );

    const result = await service.readiness();

    expect(result.status).toBe('degraded');
    expect(result.checks).toEqual({ database: 'ok', redis: 'unavailable' });
    expect(JSON.stringify(result)).not.toContain('connection refused');
  });
});
