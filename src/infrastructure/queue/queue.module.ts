import {
  Global,
  Injectable,
  Module,
} from '@nestjs/common';
import type { OnApplicationShutdown } from '@nestjs/common';
import { Queue } from 'bullmq';
import type Redis from 'ioredis';
import { REDIS_CLIENT } from '../redis/redis.constants';
import { COMIC_QUEUE, COMIC_QUEUE_NAME } from './queue.constants';

@Injectable()
class QueueLifecycle implements OnApplicationShutdown {
  constructor(private readonly queue: Queue) {}

  async onApplicationShutdown(): Promise<void> {
    await this.queue.close();
  }
}

@Global()
@Module({
  providers: [
    {
      provide: COMIC_QUEUE,
      inject: [REDIS_CLIENT],
      useFactory: (redis: Redis): Queue =>
        new Queue(COMIC_QUEUE_NAME, {
          connection: redis,
          defaultJobOptions: {
            // Jobs opt into retries only when their handler is safe to replay.
            attempts: 1,
            removeOnComplete: {
              age: 24 * 60 * 60,
              count: 1_000,
            },
            removeOnFail: {
              age: 7 * 24 * 60 * 60,
              count: 5_000,
            },
          },
        }),
    },
    {
      provide: QueueLifecycle,
      inject: [COMIC_QUEUE],
      useFactory: (queue: Queue) => new QueueLifecycle(queue),
    },
  ],
  exports: [COMIC_QUEUE],
})
export class QueueModule {}
