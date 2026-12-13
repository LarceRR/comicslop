import { Queue, Worker, type Job } from 'bullmq';
import IORedis from 'ioredis';
import { randomUUID } from 'node:crypto';

function waitForJob(worker: Worker, jobId: string): Promise<unknown> {
  return new Promise((resolve, reject) => {
    const timeout = setTimeout(() => {
      worker.off('completed', onCompleted);
      worker.off('failed', onFailed);
      reject(new Error('BullMQ integration job timed out'));
    }, 10_000);
    const onCompleted = (job: Job, result: unknown) => {
      if (job.id !== jobId) return;
      clearTimeout(timeout);
      worker.off('completed', onCompleted);
      worker.off('failed', onFailed);
      resolve(result);
    };
    const onFailed = (job: Job | undefined, error: Error) => {
      if (job?.id !== jobId) return;
      clearTimeout(timeout);
      worker.off('completed', onCompleted);
      worker.off('failed', onFailed);
      reject(error);
    };
    worker.on('completed', onCompleted);
    worker.on('failed', onFailed);
  });
}

describe('BullMQ Redis integration', () => {
  it('keeps queued work across worker restart and deduplicates stable job IDs', async () => {
    const redisUrl = process.env.REDIS_URL;
    if (!redisUrl) throw new Error('REDIS_URL is required for integration tests');
    const queueName = 'comicslop-integration-' + randomUUID();
    const connection = new IORedis(redisUrl, { maxRetriesPerRequest: null });
    const queue = new Queue(queueName, { connection });
    let worker: Worker | undefined;
    try {
      worker = new Worker(queueName, async (job) => ({ doubled: Number(job.data.value) * 2 }), {
        connection,
        concurrency: 1,
      });
      const firstCompletion = waitForJob(worker, 'stable-first');
      await worker.waitUntilReady();
      await queue.add('integration', { value: 21 }, { jobId: 'stable-first' });
      await expect(firstCompletion).resolves.toEqual({ doubled: 42 });
      await worker.close();
      worker = undefined;

      const restartedWorker = new Worker(
        queueName,
        async (job) => ({ doubled: Number(job.data.value) * 2 }),
        { connection, concurrency: 1 },
      );
      worker = restartedWorker;
      const secondCompletion = waitForJob(restartedWorker, 'stable-after-restart');
      await restartedWorker.waitUntilReady();
      const queuedWhileStopped = await queue.add(
        'integration',
        { value: 7 },
        { jobId: 'stable-after-restart' },
      );
      await expect(secondCompletion).resolves.toEqual({ doubled: 14 });

      const duplicate = await queue.add(
        'integration',
        { value: 999 },
        { jobId: 'stable-after-restart' },
      );
      expect(duplicate.id).toBe(queuedWhileStopped.id);
      expect(await duplicate.getState()).toBe('completed');
    } finally {
      await worker?.close();
      await queue.obliterate({ force: true }).catch(() => undefined);
      await queue.close();
      await connection.quit();
    }
  }, 30_000);
});
