import {
  BadRequestException,
  Controller,
  Delete,
  Get,
  Inject,
  Param,
  Post,
  Query,
  Req,
  Res,
  UseGuards,
} from '@nestjs/common';
import type { Response } from 'express';
import { OwnerSessionGuard } from '../owner/owner-session.guard';
import type { OwnerRequest } from '../owner/owner-session.guard';
import { SocialConnectionsService } from './social-connections.service';
import type { SocialProvider } from './social-connections.service';

@Controller('connections')
@UseGuards(OwnerSessionGuard)
export class SocialController {
  constructor(
    @Inject(SocialConnectionsService) private readonly connections: SocialConnectionsService,
  ) {}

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
    return this.connections.startOAuth(
      provider,
      request.ownerSessionHash as string,
      replace === 'true',
    );
  }

  @Get(':provider/oauth/callback')
  async callback(
    @Param('provider') provider: SocialProvider,
    @Req() request: OwnerRequest,
    @Res() response: Response,
    @Query('code') code?: string,
    @Query('state') state?: string,
    @Query('error') providerError?: string,
  ) {
    const result = (status: 'connected' | 'failed') =>
      '/connections?oauth=' + status + '&provider=' + encodeURIComponent(provider);
    try {
      if (providerError || !code || !state) {
        return response.redirect(303, result('failed'));
      }
      await this.connections.completeOAuth(
        provider,
        request.ownerSessionHash as string,
        code,
        state,
      );
      return response.redirect(303, result('connected'));
    } catch {
      return response.redirect(303, result('failed'));
    }
  }

  @Post(':provider/permissions/refresh')
  refreshPermissions(@Param('provider') provider: SocialProvider) {
    if (provider !== 'instagram') {
      throw new BadRequestException('Permission introspection is only supported for Instagram');
    }
    return this.connections.refreshInstagramPermissions();
  }

  @Delete(':provider')
  disconnect(@Param('provider') provider: SocialProvider) {
    return this.connections.disconnect(provider).then(() => ({ disconnected: true }));
  }
}
