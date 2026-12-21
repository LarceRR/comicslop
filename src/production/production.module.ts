import { Module } from '@nestjs/common';
import { MediaModule } from '../media/media.module';
import { OwnerModule } from '../owner/owner.module';
import { PublicationModule } from '../publication/publication.module';
import { ProductionProvidersModule } from './production-providers.module';
import { ProductionController } from './production.controller';
import { ProductionQueueRuntime } from './production-queue.runtime';
import { ProductionService } from './production.service';
import { GenerationScheduleController } from './generation-schedule.controller';
import { GenerationSchedulerService } from './generation-scheduler.service';
import { FicbookSourceProvider } from './ficbook-source.provider';

@Module({
  imports: [MediaModule, OwnerModule, ProductionProvidersModule, PublicationModule],
  controllers: [ProductionController, GenerationScheduleController],
  providers: [ProductionService, ProductionQueueRuntime, GenerationSchedulerService, FicbookSourceProvider],
  exports: [ProductionService, GenerationSchedulerService],
})
export class ProductionModule {}
