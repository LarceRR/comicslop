import { Inject, Injectable } from '@nestjs/common';
import type { OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { Worker, type Job } from 'bullmq';
import type Redis from 'ioredis';
import type { Pool } from 'pg';
import { DATABASE_POOL } from '../infrastructure/database/database.constants';
import { COMIC_QUEUE, COMIC_QUEUE_NAME } from '../infrastructure/queue/queue.constants';
import type { Queue } from 'bullmq';
import { REDIS_CLIENT } from '../infrastructure/redis/redis.constants';
import { ProductionService } from './production.service';
import { PublicationService } from '../publication/publication.service';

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
      process.stderr.write(
        'Background job failed: ' + String(job?.id ?? 'unknown') + ' (' +
        String(error.name) + ')\\n',
      );
    });
    this.dispatcherTimer = setInterval(() => {
      void Promise.all([
        this.dispatchPending(),
        this.publication.requeueDueRetries(),
      ]).catch(() => undefined);
    }, 1_000);
    this.dispatcherTimer.unref();
    await this.dispatchPending();
  }

  async onModuleDestroy(): Promise<void> {
    if (this.dispatcherTimer) clearInterval(this.dispatcherTimer);
    await this.worker?.close();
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
            [row.id, error instanceof Error ? error.message.slice(0, 500) : 'Outbox dispatch failed'],
          );
        }
      }
    } finally {
      this.dispatching = false;
    }
  }
}
