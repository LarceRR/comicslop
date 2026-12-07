import { Module } from '@nestjs/common';
import { OwnerModule } from '../owner/owner.module';
import { SocialController } from './social.controller';
import { SocialConnectionsService } from './social-connections.service';

@Module({
  imports: [OwnerModule],
  controllers: [SocialController],
  providers: [SocialConnectionsService],
  exports: [SocialConnectionsService],
})
export class SocialModule {}
