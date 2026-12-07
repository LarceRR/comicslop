import { Controller, Delete, Get, Inject, Param, Post, Query, Req, UseGuards } from '@nestjs/common';
import { OwnerSessionGuard } from '../owner/owner-session.guard';
import type { OwnerRequest } from '../owner/owner-session.guard';
import { SocialConnectionsService } from './social-connections.service';
import type { SocialProvider } from './social-connections.service';

@Controller('connections')
@UseGuards(OwnerSessionGuard)
export class SocialController {
  constructor(@Inject(SocialConnectionsService) private readonly connections: SocialConnectionsService) {}

  @Get()
  list() {
    return this.connections.listConnections();
  }

  @Post(':provider/oauth/start')
  start(
    @Param('provider') provider: SocialProvider,
    @Req() request: OwnerRequest,
    @Query('replace') replace: string | undefined,
  ) {
    return this.connections.startOAuth(provider, request.ownerSessionHash as string, replace === 'true');
  }

  @Get(':provider/oauth/callback')
  callback(
    @Param('provider') provider: SocialProvider,
    @Req() request: OwnerRequest,
    @Query('code') code: string,
    @Query('state') state: string,
  ) {
    return this.connections.completeOAuth(provider, request.ownerSessionHash as string, code, state);
  }

  @Delete(':provider')
  disconnect(@Param('provider') provider: SocialProvider) {
    return this.connections.disconnect(provider).then(() => ({ disconnected: true }));
  }
}
