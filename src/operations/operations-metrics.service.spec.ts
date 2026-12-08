import type { Pool } from 'pg';
import type { Queue } from 'bullmq';
import { OperationsMetricsService } from './operations-metrics.service';

describe('OperationsMetricsService', () => {
  it('renders bounded operational metrics without exposing identifiers or secrets', async () => {
    const database = {
      query: jest.fn()
        .mockResolvedValueOnce({ rows: [{ status: 'ready', count: '4' }] })
        .mockResolvedValueOnce({ rows: [{ status: 'published', count: '8' }] })
        .mockResolvedValueOnce({ rows: [{ provider: 'vk', status: 'connected', count: '1' }] })
        .mockResolvedValueOnce({ rows: [{ status: 'ready', count: '12' }] })
        .mockResolvedValueOnce({ rows: [{ pending: '2', oldest_age_seconds: '30' }] })
        .mockResolvedValueOnce({ rows: [{ average_seconds: '42.5' }] }),
    };
    const queue = { getJobCounts: jest.fn().mockResolvedValue({ waiting: 2, active: 1, failed: 0 }) };
    const service = new OperationsMetricsService(database as unknown as Pool, queue as unknown as Queue);
    const output = await service.renderPrometheus();
    expect(output).toContain('comicslop_generation_runs{status="ready"} 4');
    expect(output).toContain('comicslop_publication_deliveries{status="published"} 8');
    expect(output).toContain('comicslop_queue_jobs{state="waiting"} 2');
    expect(output).toContain('comicslop_outbox_oldest_pending_age_seconds 30');
    expect(output).not.toContain('access_token');
    expect(output).not.toContain('distribution_id');
  });
});
