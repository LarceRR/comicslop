import { Module } from '@nestjs/common';
import { MediaModule } from '../media/media.module';
import { OwnerModule } from '../owner/owner.module';
import { HealthModule } from '../health/health.module';
import { ProductionModule } from '../production/production.module';
import { PublicationModule } from '../publication/publication.module';
import { CrmController } from './crm.controller';
import { CrmService } from './crm.service';

@Module({
  imports: [OwnerModule, MediaModule, ProductionModule, PublicationModule, HealthModule],
  controllers: [CrmController],
  providers: [CrmService],
})
export class CrmModule {}
