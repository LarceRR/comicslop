import {
  Body,
  BadRequestException,
  Controller,
  Get,
  Headers,
  Inject,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Query,
  UseGuards,
} from '@nestjs/common';
import { OwnerSessionGuard } from '../owner/owner-session.guard';
import { ProductionService } from './production.service';
import { TextModelsService } from './text-models.service';
import { FicbookSourceProvider } from './ficbook-source.provider';

@Controller('production')
@UseGuards(OwnerSessionGuard)
export class ProductionController {
  constructor(
    @Inject(ProductionService) private readonly production: ProductionService,
    @Inject(TextModelsService) private readonly textModels: TextModelsService,
    @Inject(FicbookSourceProvider) private readonly ficbookSource: FicbookSourceProvider,
  ) {}

  @Get('pipeline-settings')
  pipelineSettings() {
    return this.production.getPipelineSettings();
  }

  @Patch('pipeline-settings')
  updatePipelineSettings(@Body() body: unknown) {
    return this.production.updatePipelineSettings(body);
  }

  @Get('text-models')
  textModelCatalog(
    @Query('provider') provider: string | undefined,
    @Query('search') search: string | undefined,
  ) {
    if (provider !== 'replicate' && provider !== 'openrouter') {
      throw new BadRequestException('provider must be replicate or openrouter');
    }
    return this.textModels.list(provider, search);
  }

  @Post('sources/ficbook/search')
  searchFicbook(@Body() body: unknown) {
    return this.ficbookSource.search(body);
  }

  @Post('sources/ficbook/random')
  randomFicbook(@Body() body: unknown) {
    return this.ficbookSource.randomWork(body);
  }

  @Post('runs')
  create(
    @Body() body: { brief?: unknown; textProvider?: unknown; textModel?: unknown; storySource?: unknown },
    @Headers('idempotency-key') idempotencyKey: string | undefined,
  ) {
    return this.production.createRun(
      typeof body.brief === 'string' ? body.brief : '',
      idempotencyKey ?? '',
      false,
      { textProvider: body.textProvider, textModel: body.textModel, storySource: body.storySource },
    );
  }

  @Get('runs')
  list(@Query('limit') limit: string | undefined) {
    const parsedLimit = limit ? Number(limit) : 50;
    return this.production.listRuns(Number.isFinite(parsedLimit) ? parsedLimit : 50);
  }

  @Get('runs/:id')
  get(@Param('id', new ParseUUIDPipe()) runId: string) {
    return this.production.getRun(runId);
  }

  @Post('runs/:id/pause')
  pause(@Param('id', new ParseUUIDPipe()) runId: string) {
    return this.production.pauseRun(runId);
  }

  @Post('runs/:id/resume')
  resume(@Param('id', new ParseUUIDPipe()) runId: string) {
    return this.production.resumeRun(runId);
  }

  @Post('runs/:id/approve')
  approve(@Param('id', new ParseUUIDPipe()) runId: string) {
    return this.production.approveRun(runId);
  }

  @Post('runs/:id/retry')
  retry(@Param('id', new ParseUUIDPipe()) runId: string) {
    return this.production.retryRun(runId);
  }

  @Post('runs/:id/cancel')
  cancel(@Param('id', new ParseUUIDPipe()) runId: string) {
    return this.production.cancelRun(runId);
  }
}
