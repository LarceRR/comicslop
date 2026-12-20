import { Module } from '@nestjs/common';
import { OwnerModule } from '../owner/owner.module';
import { OperationsController } from './operations.controller';
import { OperationsMetricsService } from './operations-metrics.service';
import { OperationsMetricsGuard } from './operations-metrics.guard';

@Module({
  imports: [OwnerModule],
  controllers: [OperationsController],
  providers: [OperationsMetricsService, OperationsMetricsGuard],
})
export class OperationsModule {}
