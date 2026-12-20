import { Controller, Get, Inject, Res, UseGuards } from '@nestjs/common';
import type { Response } from 'express';
import { OperationsMetricsGuard } from './operations-metrics.guard';
import { OperationsMetricsService } from './operations-metrics.service';

@Controller('operations')
@UseGuards(OperationsMetricsGuard)
export class OperationsController {
  constructor(
    @Inject(OperationsMetricsService) private readonly metrics: OperationsMetricsService,
  ) {}

  @Get('metrics')
  async metricsEndpoint(@Res() response: Response): Promise<void> {
    response.type('text/plain; version=0.0.4; charset=utf-8');
    response.send(await this.metrics.renderPrometheus());
  }
}
