import { Module } from '@nestjs/common';
import { ConfigModule, ConfigService } from '@nestjs/config';
import { LoggerModule } from 'nestjs-pino';
import { validateEnvironment } from './config/environment';
import { HealthModule } from './health/health.module';
import { DatabaseModule } from './infrastructure/database/database.module';
import { QueueModule } from './infrastructure/queue/queue.module';
import { RedisModule } from './infrastructure/redis/redis.module';
import { OwnerModule } from './owner/owner.module';
import { OperationsModule } from './operations/operations.module';
import { ProductionModule } from './production/production.module';
import { CrmModule } from './crm/crm.module';

@Module({
  imports: [
    ConfigModule.forRoot({
      isGlobal: true,
      cache: true,
      validate: validateEnvironment,
    }),
    LoggerModule.forRootAsync({
      imports: [ConfigModule],
      inject: [ConfigService],
      useFactory: (config: ConfigService) => ({
        pinoHttp: {
          level: config.get<string>('LOG_LEVEL', 'info'),
          redact: {
            paths: [
              'req.headers.authorization',
              'req.headers.cookie',
              'req.headers.x-api-key',
              'req.body.password',
              'req.body.accessToken',
              'req.body.refreshToken',
              'req.body.clientSecret',
              'req.body.token',
              'req.query.code',
              'req.query.state',
            ],
            censor: '[REDACTED]',
          },
          serializers: {
            req: (request: { id?: string; method?: string; url?: string }) => ({
              id: request.id,
              method: request.method,
              url: request.url?.split('?')[0],
            }),
          },
        },
      }),
    }),
    DatabaseModule,
    RedisModule,
    QueueModule,
    HealthModule,
    OwnerModule,
    ProductionModule,
    OperationsModule,
    CrmModule,
  ],
})
export class AppModule {}
