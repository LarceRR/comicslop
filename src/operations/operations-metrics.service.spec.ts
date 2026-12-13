import type { Pool } from 'pg';
import type { Queue } from 'bullmq';
import { OperationsMetricsService } from './operations-metrics.service';

describe('OperationsMetricsService', () => {
  it('renders bounded operational metrics without exposing identifiers or secrets', async () => {
    const database = {
      query: jest
        .fn()
        .mockResolvedValueOnce({ rows: [{ status: 'ready', count: '4' }] })
        .mockResolvedValueOnce({ rows: [{ status: 'published', count: '8' }] })
        .mockResolvedValueOnce({ rows: [{ provider: 'vk', status: 'connected', count: '1' }] })
        .mockResolvedValueOnce({ rows: [{ status: 'ready', count: '12' }] })
        .mockResolvedValueOnce({ rows: [{ pending: '2', oldest_age_seconds: '30' }] })
        .mockResolvedValueOnce({ rows: [{ average_seconds: '42.5' }] })
        .mockResolvedValueOnce({
          rows: [{ timezone: 'Europe/Amsterdam', daily_quota: '4', used: '2' }],
        })
        .mockResolvedValueOnce({ rows: [{ provider: 'instagram', seconds_to_expiry: '86400' }] })
        .mockResolvedValueOnce({ rows: [{ provider: 'vk', retries: '3' }] }),
    };
    const queue = {
      getJobCounts: jest.fn().mockResolvedValue({ waiting: 2, active: 1, failed: 0 }),
    };
    const service = new OperationsMetricsService(
      database as unknown as Pool,
      queue as unknown as Queue,
    );
    const output = await service.renderPrometheus();
    expect(output).toContain('comicslop_generation_runs{status="ready"} 4');
    expect(output).toContain('comicslop_publication_deliveries{status="published"} 8');
    expect(output).toContain('comicslop_queue_jobs{state="waiting"} 2');
    expect(output).toContain('comicslop_outbox_oldest_pending_age_seconds 30');
    expect(output).toContain('comicslop_daily_generation_used{timezone="Europe_Amsterdam"} 2');
    expect(output).toContain(
      'comicslop_social_token_seconds_to_expiry{provider="instagram"} 86400',
    );
    expect(output).toContain('comicslop_publication_retries_total{provider="vk"} 3');
    expect(output).not.toContain('access_token');
    expect(output).not.toContain('distribution_id');
  });
});
