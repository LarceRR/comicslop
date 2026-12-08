import { Inject, Injectable } from '@nestjs/common';
import type { Pool } from 'pg';
import type { Queue } from 'bullmq';
import { DATABASE_POOL } from '../infrastructure/database/database.constants';
import { COMIC_QUEUE } from '../infrastructure/queue/queue.constants';

interface CountRow { status: string; count: string; }

function metricLabel(value: string): string {
  return value.replace(/[^a-zA-Z0-9_]/g, '_');
}

@Injectable()
export class OperationsMetricsService {
  constructor(
    @Inject(DATABASE_POOL) private readonly database: Pool,
    @Inject(COMIC_QUEUE) private readonly queue: Queue,
  ) {}

  async renderPrometheus(): Promise<string> {
    const [generation, deliveries, connections, media, outbox, duration, queueCounts] = await Promise.all([
      this.database.query<CountRow>('SELECT status, count(*)::text AS count FROM generation_runs GROUP BY status'),
      this.database.query<CountRow>('SELECT status, count(*)::text AS count FROM publication_deliveries GROUP BY status'),
      this.database.query<{ provider: string; status: string; count: string }>('SELECT provider, status, count(*)::text AS count FROM social_connections GROUP BY provider, status'),
      this.database.query<CountRow>('SELECT status, count(*)::text AS count FROM media_assets GROUP BY status'),
      this.database.query<{ pending: string; oldest_age_seconds: string | null }>("SELECT count(*) FILTER (WHERE dispatched_at IS NULL)::text AS pending, EXTRACT(EPOCH FROM (now() - min(created_at) FILTER (WHERE dispatched_at IS NULL)))::text AS oldest_age_seconds FROM job_outbox"),
      this.database.query<{ average_seconds: string | null }>("SELECT avg(EXTRACT(EPOCH FROM (completed_at - started_at)))::text AS average_seconds FROM generation_runs WHERE status = 'ready' AND started_at IS NOT NULL AND completed_at IS NOT NULL"),
      this.queue.getJobCounts('waiting', 'active', 'delayed', 'failed', 'completed'),
    ]);
    const lines = [
      '# HELP comicslop_generation_runs Number of generation runs by state.',
      '# TYPE comicslop_generation_runs gauge',
      ...generation.rows.map((row) => 'comicslop_generation_runs{status="' + metricLabel(row.status) + '"} ' + row.count),
      '# HELP comicslop_publication_deliveries Number of destination deliveries by state.',
      '# TYPE comicslop_publication_deliveries gauge',
      ...deliveries.rows.map((row) => 'comicslop_publication_deliveries{status="' + metricLabel(row.status) + '"} ' + row.count),
      '# HELP comicslop_social_connections Number of owner connections by provider and state.',
      '# TYPE comicslop_social_connections gauge',
      ...connections.rows.map((row) => 'comicslop_social_connections{provider="' + metricLabel(row.provider) + '",status="' + metricLabel(row.status) + '"} ' + row.count),
      '# HELP comicslop_media_assets Number of stored media assets by state.',
      '# TYPE comicslop_media_assets gauge',
      ...media.rows.map((row) => 'comicslop_media_assets{status="' + metricLabel(row.status) + '"} ' + row.count),
      '# HELP comicslop_queue_jobs BullMQ jobs by state.',
      '# TYPE comicslop_queue_jobs gauge',
      ...Object.entries(queueCounts).map(([state, count]) => 'comicslop_queue_jobs{state="' + metricLabel(state) + '"} ' + String(count)),
      '# HELP comicslop_outbox_pending_events Durable outbox events waiting for dispatch.',
      '# TYPE comicslop_outbox_pending_events gauge',
      'comicslop_outbox_pending_events ' + (outbox.rows[0]?.pending ?? '0'),
      '# HELP comicslop_outbox_oldest_pending_age_seconds Age of the oldest undispatched outbox event.',
      '# TYPE comicslop_outbox_oldest_pending_age_seconds gauge',
      'comicslop_outbox_oldest_pending_age_seconds ' + (outbox.rows[0]?.oldest_age_seconds ?? '0'),
      '# HELP comicslop_generation_average_duration_seconds Average duration of completed generation runs.',
      '# TYPE comicslop_generation_average_duration_seconds gauge',
      'comicslop_generation_average_duration_seconds ' + (duration.rows[0]?.average_seconds ?? '0'),
    ];
    return lines.join('\n') + '\n';
  }
}
