import { Module } from '@nestjs/common';
import { OwnerController } from './owner.controller';
import { OwnerAuthService } from './owner-auth.service';
import { OwnerSessionGuard } from './owner-session.guard';

@Module({
  controllers: [OwnerController],
  providers: [OwnerAuthService, OwnerSessionGuard],
  exports: [OwnerAuthService, OwnerSessionGuard],
})
export class OwnerModule {}
