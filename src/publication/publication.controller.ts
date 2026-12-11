import {
  Body,
  Controller,
  Get,
  Inject,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Query,
  UseGuards,
} from '@nestjs/common';
import { OwnerSessionGuard } from '../owner/owner-session.guard';
import { PublicationService } from './publication.service';

@Controller('publications')
@UseGuards(OwnerSessionGuard)
export class PublicationController {
  constructor(
    @Inject(PublicationService)
    private readonly publication: PublicationService,
  ) {}

  @Post('content/:contentId/distribute')
  distribute(@Param('contentId', new ParseUUIDPipe()) contentId: string) {
    return this.publication.createForContent(contentId);
  }

  @Get('distributions')
  list(@Query('limit') limit: string | undefined) {
    const parsed = limit ? Number(limit) : 50;
    return this.publication.listDistributions(Number.isFinite(parsed) ? parsed : 50);
  }

  @Get('distributions/:id')
  get(@Param('id', new ParseUUIDPipe()) id: string) {
    return this.publication.getDistribution(id);
  }

  @Get('deliveries/:id')
  getDelivery(@Param('id', new ParseUUIDPipe()) id: string) {
    return this.publication.getDelivery(id);
  }

  @Post('deliveries/:id/retry')
  retry(@Param('id', new ParseUUIDPipe()) id: string) {
    return this.publication.retryDelivery(id);
  }

  @Post('deliveries/:id/reconcile')
  reconcile(
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body() body: {
      outcome?: 'published' | 'not_published';
      externalPostId?: string;
      permalink?: string;
      note?: string;
    },
  ) {
    return this.publication.reconcileDelivery(id, body);
  }

  @Post('deliveries/:id/cancel')
  cancel(@Param('id', new ParseUUIDPipe()) id: string) {
    return this.publication.cancelDelivery(id);
  }

  @Post('deliveries/:id/schedule')
  schedule(
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body() body: { scheduledAt?: string },
  ) {
    return this.publication.scheduleDelivery(id, body.scheduledAt);
  }

  @Patch('deliveries/:id/schedule')
  reschedule(
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body() body: { scheduledAt?: string },
  ) {
    return this.publication.scheduleDelivery(id, body.scheduledAt);
  }

  @Post('deliveries/:id/publish-now')
  publishNow(@Param('id', new ParseUUIDPipe()) id: string) {
    return this.publication.publishDeliveryNow(id);
  }
}
