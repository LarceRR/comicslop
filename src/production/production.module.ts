import { Module } from '@nestjs/common';
import { MediaModule } from '../media/media.module';
import { OwnerModule } from '../owner/owner.module';
import { ProductionProvidersModule } from './production.module';
import { ProductionController } from './production.controller';
import { ProductionQueueRuntime } from './production-queue.runtime';
import { ProductionService } from './production.service';

@Module({
  imports: [MediaModule, OwnerModule, ProductionProvidersModule],
  controllers: [ProductionController],
  providers: [ProductionService, ProductionQueueRuntime],
  exports: [ProductionService],
})
export class ProductionModule {}
