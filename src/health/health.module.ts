import { Module } from '@nestjs/common';
import type { Pool } from 'pg';
import type Redis from 'ioredis';
import { DATABASE_POOL } from '../infrastructure/database/database.constants';
import { REDIS_CLIENT } from '../infrastructure/redis/redis.constants';
import { HealthController } from './health.controller';
import { HealthService } from './health.service';

@Module({
  controllers: [HealthController],
  providers: [
    {
      provide: HealthService,
      inject: [DATABASE_POOL, REDIS_CLIENT],
      useFactory: (database: Pool, redis: Redis): HealthService =>
        new HealthService(database, redis),
    },
  ],
  exports: [HealthService],
})
export class HealthModule {}
