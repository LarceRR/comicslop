import {
  Global,
  Injectable,
  Module,
} from '@nestjs/common';
import type { OnApplicationShutdown } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import Redis from 'ioredis';
import { REDIS_CLIENT } from './redis.constants';

@Injectable()
class RedisLifecycle implements OnApplicationShutdown {
  constructor(private readonly redis: Redis) {}

  async onApplicationShutdown(): Promise<void> {
    if (this.redis.status === 'ready') {
      await this.redis.quit();
      return;
    }

    this.redis.disconnect();
  }
}

@Global()
@Module({
  providers: [
    {
      provide: REDIS_CLIENT,
      inject: [ConfigService],
      useFactory: (config: ConfigService): Redis =>
        new Redis(config.getOrThrow<string>('REDIS_URL'), {
          lazyConnect: true,
          maxRetriesPerRequest: null,
          enableReadyCheck: true,
          connectTimeout: 5_000,
          retryStrategy: (attempt) => Math.min(attempt * 500, 5_000),
        }),
    },
    {
      provide: RedisLifecycle,
      inject: [REDIS_CLIENT],
      useFactory: (redis: Redis) => new RedisLifecycle(redis),
    },
  ],
  exports: [REDIS_CLIENT],
})
export class RedisModule {}
