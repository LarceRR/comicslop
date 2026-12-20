import { Inject, Injectable } from '@nestjs/common';
import type { Pool } from 'pg';
import type { Queue } from 'bullmq';
import { DATABASE_POOL } from '../infrastructure/database/database.constants';
import { COMIC_QUEUE } from '../infrastructure/queue/queue.constants';

interface CountRow {
  status: string;
  count: string;
}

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
    const [
      generation,
      deliveries,
      connections,
      media,
      outbox,
      duration,
      quota,
      tokenExpiry,
      retries,
      queueCounts,
    ] = await Promise.all([
      this.database.query<CountRow>(
        'SELECT status, count(*)::text AS count FROM generation_runs GROUP BY status',
      ),
      this.database.query<CountRow>(
        'SELECT status, count(*)::text AS count FROM publication_deliveries GROUP BY status',
      ),
      this.database.query<{ provider: string; status: string; count: string }>(
        'SELECT provider, status, count(*)::text AS count FROM social_connections GROUP BY provider, status',
      ),
      this.database.query<CountRow>(
        'SELECT status, count(*)::text AS count FROM media_assets GROUP BY status',
      ),
      this.database.query<{ pending: string; oldest_age_seconds: string | null }>(
        'SELECT count(*) FILTER (WHERE dispatched_at IS NULL)::text AS pending, EXTRACT(EPOCH FROM (now() - min(created_at) FILTER (WHERE dispatched_at IS NULL)))::text AS oldest_age_seconds FROM job_outbox',
      ),
      this.database.query<{ average_seconds: string | null }>(
        "SELECT avg(EXTRACT(EPOCH FROM (completed_at - started_at)))::text AS average_seconds FROM generation_runs WHERE status = 'ready' AND started_at IS NOT NULL AND completed_at IS NOT NULL",
      ),
      this.database.query<{ timezone: string; daily_quota: string; used: string }>(
        'SELECT timezone, daily_quota::text AS daily_quota, (SELECT count(*)::text FROM generation_runs WHERE quota_date = timezone(s.timezone, now())::date AND quota_consumed = true) AS used FROM generation_schedule_settings s WHERE singleton = true',
      ),
      this.database.query<{ provider: string; seconds_to_expiry: string }>(
        "SELECT provider, EXTRACT(EPOCH FROM (min(token_expires_at) - now()))::text AS seconds_to_expiry FROM social_connections WHERE status = 'connected' AND token_expires_at IS NOT NULL GROUP BY provider",
      ),
      this.database.query<{ provider: string; retries: string }>(
        'SELECT provider, sum(retry_count)::text AS retries FROM publication_deliveries GROUP BY provider',
      ),
      this.queue.getJobCounts('waiting', 'active', 'delayed', 'failed', 'completed'),
    ]);
    const lines = [
      '# HELP comicslop_generation_runs Number of generation runs by state.',
      '# TYPE comicslop_generation_runs gauge',
      ...generation.rows.map(
        (row) => 'comicslop_generation_runs{status="' + metricLabel(row.status) + '"} ' + row.count,
      ),
      '# HELP comicslop_publication_deliveries Number of destination deliveries by state.',
      '# TYPE comicslop_publication_deliveries gauge',
      ...deliveries.rows.map(
        (row) =>
          'comicslop_publication_deliveries{status="' + metricLabel(row.status) + '"} ' + row.count,
      ),
      '# HELP comicslop_social_connections Number of owner connections by provider and state.',
      '# TYPE comicslop_social_connections gauge',
      ...connections.rows.map(
        (row) =>
          'comicslop_social_connections{provider="' +
          metricLabel(row.provider) +
          '",status="' +
          metricLabel(row.status) +
          '"} ' +
          row.count,
      ),
      '# HELP comicslop_media_assets Number of stored media assets by state.',
      '# TYPE comicslop_media_assets gauge',
      ...media.rows.map(
        (row) => 'comicslop_media_assets{status="' + metricLabel(row.status) + '"} ' + row.count,
      ),
      '# HELP comicslop_queue_jobs BullMQ jobs by state.',
      '# TYPE comicslop_queue_jobs gauge',
      ...Object.entries(queueCounts).map(
        ([state, count]) =>
          'comicslop_queue_jobs{state="' + metricLabel(state) + '"} ' + String(count),
      ),
      '# HELP comicslop_outbox_pending_events Durable outbox events waiting for dispatch.',
      '# TYPE comicslop_outbox_pending_events gauge',
      'comicslop_outbox_pending_events ' + (outbox.rows[0]?.pending ?? '0'),
      '# HELP comicslop_outbox_oldest_pending_age_seconds Age of the oldest undispatched outbox event.',
      '# TYPE comicslop_outbox_oldest_pending_age_seconds gauge',
      'comicslop_outbox_oldest_pending_age_seconds ' + (outbox.rows[0]?.oldest_age_seconds ?? '0'),
      '# HELP comicslop_daily_generation_quota Daily generation quota for the owner local date.',
      '# TYPE comicslop_daily_generation_quota gauge',
      ...quota.rows.map(
        (row) =>
          'comicslop_daily_generation_quota{timezone="' +
          metricLabel(row.timezone) +
          '"} ' +
          row.daily_quota,
      ),
      '# HELP comicslop_daily_generation_used Generation units consumed on the owner local date.',
      '# TYPE comicslop_daily_generation_used gauge',
      ...quota.rows.map(
        (row) =>
          'comicslop_daily_generation_used{timezone="' +
          metricLabel(row.timezone) +
          '"} ' +
          row.used,
      ),
      '# HELP comicslop_social_token_seconds_to_expiry Seconds until the connected social token expires.',
      '# TYPE comicslop_social_token_seconds_to_expiry gauge',
      ...tokenExpiry.rows.map(
        (row) =>
          'comicslop_social_token_seconds_to_expiry{provider="' +
          metricLabel(row.provider) +
          '"} ' +
          row.seconds_to_expiry,
      ),
      '# HELP comicslop_publication_retries_total Total destination retry attempts by provider.',
      '# TYPE comicslop_publication_retries_total gauge',
      ...retries.rows.map(
        (row) =>
          'comicslop_publication_retries_total{provider="' +
          metricLabel(row.provider) +
          '"} ' +
          row.retries,
      ),
      '# HELP comicslop_generation_average_duration_seconds Average duration of completed generation runs.',
      '# TYPE comicslop_generation_average_duration_seconds gauge',
      'comicslop_generation_average_duration_seconds ' + (duration.rows[0]?.average_seconds ?? '0'),
    ];
    return lines.join('\n') + '\n';
  }
}
