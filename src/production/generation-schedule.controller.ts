import { Body, Controller, Get, Inject, Patch, Post, UseGuards } from '@nestjs/common';
import { OwnerSessionGuard } from '../owner/owner-session.guard';
import { GenerationSchedulerService } from './generation-scheduler.service';
import type { GenerationScheduleSettings } from './generation-scheduler.service';

@Controller('schedule')
@UseGuards(OwnerSessionGuard)
export class GenerationScheduleController {
  constructor(
    @Inject(GenerationSchedulerService)
    private readonly scheduler: GenerationSchedulerService,
  ) {}

  @Get('settings')
  getSettings() {
    return this.scheduler.getSettings();
  }

  @Patch('settings')
  updateSettings(@Body() body: Partial<GenerationScheduleSettings>) {
    return this.scheduler.updateSettings(body);
  }

  @Get('status')
  getStatus() {
    return this.scheduler.getStatus();
  }

  @Post('reset-counter')
  resetCounter() {
    return this.scheduler.resetDailyCounter();
  }
}
