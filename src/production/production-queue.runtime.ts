import { Inject, Injectable } from '@nestjs/common';
import { PinoLogger } from 'nestjs-pino';
import type { OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { Worker, type Job } from 'bullmq';
import type Redis from 'ioredis';
import type { Pool, PoolClient } from 'pg';
import { DATABASE_POOL } from '../infrastructure/database/database.constants';
import { COMIC_QUEUE, COMIC_QUEUE_NAME } from '../infrastructure/queue/queue.constants';
import type { Queue } from 'bullmq';
import { REDIS_CLIENT } from '../infrastructure/redis/redis.constants';
import { ProductionService } from './production.service';
import { PublicationService } from '../publication/publication.service';
import { MediaService } from '../media/media.service';

interface OutboxRow {
  id: string;
  event_type: string;
  aggregate_id: string;
  payload: { runId?: string; deliveryId?: string };
}

@Injectable()
export class ProductionQueueRuntime implements OnModuleInit, OnModuleDestroy {
  private worker: Worker | undefined;
  private dispatcherTimer: NodeJS.Timeout | undefined;
  private dispatching = false;

  constructor(
    @Inject(DATABASE_POOL) private readonly database: Pool,
    @Inject(COMIC_QUEUE) private readonly queue: Queue,
    @Inject(REDIS_CLIENT) private readonly redis: Redis,
    @Inject(ProductionService) private readonly production: ProductionService,
    @Inject(PublicationService) private readonly publication: PublicationService,
    @Inject(MediaService) private readonly media: MediaService,
    @Inject(PinoLogger) private readonly logger: PinoLogger,
  ) {}

  async onModuleInit(): Promise<void> {
    const connection = this.redis.duplicate();
    this.worker = new Worker(
      COMIC_QUEUE_NAME,
      async (job: Job) => {
        if (job.name === 'generate-comic') {
          const data = job.data as { runId?: string };
          if (!data.runId) throw new Error('Generation queue job is missing runId');
          await this.production.processRun(data.runId);
          return;
        }
        if (job.name === 'publish-delivery') {
          const data = job.data as { deliveryId?: string };
          if (!data.deliveryId) throw new Error('Publication queue job is missing deliveryId');
          await this.publication.processDelivery(data.deliveryId);
          return;
        }
        throw new Error('Unsupported comicslop queue job: ' + job.name);
      },
      { connection, concurrency: 2 },
    );
    this.worker.on('failed', (job, error) => {
      this.logger.error(
        {
          jobId: job?.id ?? null,
          jobName: job?.name ?? null,
          runId: (job?.data as { runId?: string } | undefined)?.runId ?? null,
          deliveryId: (job?.data as { deliveryId?: string } | undefined)?.deliveryId ?? null,
          errorName: error.name,
        },
        'Background job failed',
      );
    });
    this.dispatcherTimer = setInterval(() => {
      void Promise.all([
        this.dispatchPending(),
        this.production.requeueDueRetries(),
        this.publication.requeueDueRetries(),
        this.publication.requeueDueSchedules(),
        this.recoverStaleGenerationRuns(),
        this.publication.recoverStalePublishing(),
        this.media.cleanupAbandonedStorage(),
        this.reconcileMissingQueueJobs(),
      ]).catch(() => undefined);
    }, 1_000);
    this.dispatcherTimer.unref();
    await this.dispatchPending();
  }

  async onModuleDestroy(): Promise<void> {
    if (this.dispatcherTimer) clearInterval(this.dispatcherTimer);
    await this.worker?.close();
  }

  private recoveryRunning = false;

  async recoverStaleGenerationRuns(): Promise<void> {
    if (this.recoveryRunning) return;
    this.recoveryRunning = true;
    let client: PoolClient | undefined;
    try {
      client = await this.database.connect();
      await client.query('BEGIN');
      const stale = await client.query<{ id: string; pause_requested: boolean }>(
        "SELECT id, pause_requested FROM generation_runs WHERE status = 'running' AND updated_at < now() - interval '2 minutes' ORDER BY updated_at LIMIT 25 FOR UPDATE SKIP LOCKED",
      );
      for (const row of stale.rows) {
        const recoveredStatus = row.pause_requested ? 'paused' : 'queued';
        await client.query(
          "UPDATE generation_stage_runs SET status = 'failed', error_message = 'Worker interrupted before this stage completed; the run will resume from the last saved checkpoint.', finished_at = now() WHERE generation_run_id = $1 AND status = 'started'",
          [row.id],
        );
        await client.query(
          "UPDATE generation_runs SET status = $2, current_stage = $3, pause_requested = false, pause_reason = CASE WHEN $2 = 'paused' THEN 'user' ELSE 'worker_recovery' END, error_message = 'Recovered after worker interruption; continuing the same generation run.', updated_at = now() WHERE id = $1 AND status = 'running'",
          [row.id, recoveredStatus, recoveredStatus],
        );
        if (!row.pause_requested) {
          await client.query(
            "INSERT INTO job_outbox (event_type, aggregate_id, payload) VALUES ('generation.run', $1, $2::jsonb)",
            [row.id, JSON.stringify({ runId: row.id })],
          );
        }
        await client.query(
          "INSERT INTO audit_events (event_type, subject_type, subject_id, metadata) VALUES ('generation.recovered', 'generation_run', $1, $2::jsonb)",
          [row.id, JSON.stringify({ reason: 'stale_running_worker' })],
        );
      }
      await client.query('COMMIT');
    } catch (error) {
      await client?.query('ROLLBACK').catch(() => undefined);
      throw error;
    } finally {
      client?.release();
      this.recoveryRunning = false;
    }
  }

  async reconcileMissingQueueJobs(): Promise<void> {
    const result = await this.database.query<OutboxRow>(
      "SELECT o.id, o.event_type, o.aggregate_id, o.payload FROM job_outbox o WHERE o.dispatched_at IS NOT NULL AND o.created_at > now() - interval '7 days' AND ((o.event_type = 'generation.run' AND EXISTS (SELECT 1 FROM generation_runs g WHERE g.id = o.aggregate_id AND g.status = 'queued')) OR (o.event_type = 'publication.delivery' AND EXISTS (SELECT 1 FROM publication_deliveries d WHERE d.id = o.aggregate_id AND d.status = 'queued'))) ORDER BY o.created_at LIMIT 25",
    );
    for (const row of result.rows) {
      const jobId = 'outbox-' + row.id;
      const job = await this.queue.getJob(jobId);
      if (!job) {
        await this.database.query(
          'UPDATE job_outbox SET dispatched_at = NULL, locked_until = NULL WHERE id = $1 AND dispatched_at IS NOT NULL',
          [row.id],
        );
        continue;
      }
      const state = await job.getState();
      if (state === 'failed') {
        await job.remove().catch(() => undefined);
        await this.database.query(
          'UPDATE job_outbox SET dispatched_at = NULL, locked_until = NULL WHERE id = $1 AND dispatched_at IS NOT NULL',
          [row.id],
        );
      }
    }
  }

  async dispatchPending(): Promise<void> {
    if (this.dispatching) return;
    this.dispatching = true;
    try {
      const client = await this.database.connect();
      let rows: OutboxRow[] = [];
      try {
        await client.query('BEGIN');
        const selected = await client.query<OutboxRow>(
          'SELECT id, event_type, aggregate_id, payload FROM job_outbox WHERE dispatched_at IS NULL AND (locked_until IS NULL OR locked_until < now()) ORDER BY created_at, id LIMIT 25 FOR UPDATE SKIP LOCKED',
        );
        rows = selected.rows;
        for (const row of rows) {
          await client.query(
            "UPDATE job_outbox SET locked_until = now() + interval '1 minute', attempts = attempts + 1 WHERE id = $1",
            [row.id],
          );
        }
        await client.query('COMMIT');
      } catch (error) {
        await client.query('ROLLBACK').catch(() => undefined);
        throw error;
      } finally {
        client.release();
      }

      for (const row of rows) {
        try {
          if (row.event_type === 'generation.run' && row.payload.runId) {
            await this.queue.add(
              'generate-comic',
              { runId: row.payload.runId },
              { jobId: 'outbox-' + row.id, attempts: 1 },
            );
          } else if (row.event_type === 'publication.delivery' && row.payload.deliveryId) {
            await this.queue.add(
              'publish-delivery',
              { deliveryId: row.payload.deliveryId },
              { jobId: 'outbox-' + row.id, attempts: 1 },
            );
          } else {
            throw new Error('Unknown or invalid outbox event');
          }
          await this.database.query(
            'UPDATE job_outbox SET dispatched_at = now(), locked_until = NULL, last_error = NULL WHERE id = $1',
            [row.id],
          );
        } catch (error) {
          await this.database.query(
            'UPDATE job_outbox SET locked_until = NULL, last_error = $2 WHERE id = $1',
            [
              row.id,
              error instanceof Error ? error.message.slice(0, 500) : 'Outbox dispatch failed',
            ],
          );
        }
      }
    } finally {
      this.dispatching = false;
    }
  }
}
