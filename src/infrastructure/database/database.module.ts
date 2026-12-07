import {
  Global,
  Injectable,
  Module,
} from '@nestjs/common';
import type { OnApplicationShutdown } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Pool } from 'pg';
import { DATABASE_POOL } from './database.constants';

@Injectable()
class DatabaseLifecycle implements OnApplicationShutdown {
  constructor(private readonly pool: Pool) {}

  async onApplicationShutdown(): Promise<void> {
    await this.pool.end();
  }
}

@Global()
@Module({
  providers: [
    {
      provide: DATABASE_POOL,
      inject: [ConfigService],
      useFactory: (config: ConfigService): Pool =>
        new Pool({
          connectionString: config.getOrThrow<string>('DATABASE_URL'),
          max: config.getOrThrow<number>('DATABASE_POOL_MAX'),
          connectionTimeoutMillis: 5_000,
          idleTimeoutMillis: 30_000,
          keepAlive: true,
          application_name: 'comicslop-api',
        }),
    },
    {
      provide: DatabaseLifecycle,
      inject: [DATABASE_POOL],
      useFactory: (pool: Pool) => new DatabaseLifecycle(pool),
    },
  ],
  exports: [DATABASE_POOL],
})
export class DatabaseModule {}
