import { Module } from '@nestjs/common';
import { OwnerModule } from '../owner/owner.module';
import { OperationsController } from './operations.controller';
import { OperationsMetricsService } from './operations-metrics.service';

@Module({
  imports: [OwnerModule],
  controllers: [OperationsController],
  providers: [OperationsMetricsService],
})
export class OperationsModule {}
