import {
  BadRequestException,
  Body,
  Controller,
  Delete,
  Get,
  Inject,
  Post,
  Req,
  Res,
  UseGuards,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { Response } from 'express';
import { OwnerAuthService } from './owner-auth.service';
import {
  clearOwnerSessionCookie,
  OwnerSessionGuard,
  ownerSessionCookie,
} from './owner-session.guard';
import type { OwnerRequest } from './owner-session.guard';

@Controller('owner')
export class OwnerController {
  constructor(
    @Inject(OwnerAuthService) private readonly auth: OwnerAuthService,
    @Inject(ConfigService) private readonly config: ConfigService,
  ) {}

  @Post('session')
  async login(
    @Body() body: { password?: unknown },
    @Res({ passthrough: true }) response: Response,
  ): Promise<{ authenticated: true; expiresAt: string }> {
    if (typeof body.password !== 'string') {
      throw new BadRequestException('password must be a string');
    }
    const session = await this.auth.createSession(body.password);
    const ttlSeconds = this.config.get<number>('OWNER_SESSION_TTL_HOURS', 168) * 3600;
    const path = '/' + this.config.get<string>('API_PREFIX', 'api/v1');
    response.setHeader(
      'Set-Cookie',
      ownerSessionCookie(
        session.token,
        ttlSeconds,
        this.config.get<string>('NODE_ENV') === 'production',
        path,
      ),
    );
    return { authenticated: true, expiresAt: session.expiresAt };
  }

  @Get('session')
  @UseGuards(OwnerSessionGuard)
  async status(@Req() request: OwnerRequest): Promise<{ authenticated: true; expiresAt: string }> {
    const tokenHash = request.ownerSessionHash;
    const result = await this.auth.resolveSessionFromHash(tokenHash);
    return { authenticated: true, expiresAt: result };
  }

  @Delete('session')
  @UseGuards(OwnerSessionGuard)
  async logout(
    @Req() request: OwnerRequest,
    @Res({ passthrough: true }) response: Response,
  ): Promise<{ authenticated: false }> {
    if (request.ownerSessionHash) await this.auth.revokeSession(request.ownerSessionHash);
    const path = '/' + this.config.get<string>('API_PREFIX', 'api/v1');
    response.setHeader(
      'Set-Cookie',
      clearOwnerSessionCookie(this.config.get<string>('NODE_ENV') === 'production', path),
    );
    return { authenticated: false };
  }
}
