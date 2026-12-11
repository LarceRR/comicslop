import { Module } from '@nestjs/common';
import { MediaModule } from '../media/media.module';
import { OwnerModule } from '../owner/owner.module';
import { SocialModule } from '../social/social.module';
import { PublicationController } from './publication.controller';
import { PublicationService } from './publication.service';
import {
  InstagramPublicationAdapter,
  MockInstagramPublicationAdapter,
  MockVkPublicationAdapter,
  VkPublicationAdapter,
} from './platform-adapters';

@Module({
  imports: [MediaModule, OwnerModule, SocialModule],
  controllers: [PublicationController],
  providers: [
    PublicationService,
    MockVkPublicationAdapter,
    MockInstagramPublicationAdapter,
    VkPublicationAdapter,
    InstagramPublicationAdapter,
  ],
  exports: [PublicationService],
})
export class PublicationModule {}
