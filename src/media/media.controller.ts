import {
  BadRequestException,
  Body,
  Controller,
  Delete,
  Get,
  Inject,
  Param,
  Patch,
  Post,
  Query,
  Res,
  UseGuards,
} from '@nestjs/common';
import type { Response } from 'express';
import { OwnerSessionGuard } from '../owner/owner-session.guard';
import { MediaService } from './media.service';

@Controller('media')
export class MediaController {
  constructor(@Inject(MediaService) private readonly media: MediaService) {}

  @Get('public/:assetId')
  async publicAsset(
    @Param('assetId') assetId: string,
    @Query('expires') expires: string,
    @Query('signature') signature: string,
    @Res() response: Response,
  ): Promise<void> {
    const result = await this.media.getPublicAsset(assetId, Number(expires), signature);
    response.setHeader('Content-Type', result.mimeType);
    response.setHeader('Cache-Control', 'public, max-age=3600');
    response.setHeader('X-Content-Type-Options', 'nosniff');
    response.send(result.bytes);
  }

  @Get('assets/:assetId')
  @UseGuards(OwnerSessionGuard)
  async privateAsset(@Param('assetId') assetId: string, @Res() response: Response): Promise<void> {
    const result = await this.media.getPrivateAsset(assetId);
    response.setHeader('Content-Type', result.mimeType);
    response.setHeader('Cache-Control', 'private, max-age=300');
    response.setHeader('X-Content-Type-Options', 'nosniff');
    response.send(result.bytes);
  }

  @Get(':contentId/slides')
  @UseGuards(OwnerSessionGuard)
  list(@Param('contentId') contentId: string) {
    return this.media.listSlides(contentId);
  }

  @Post(':contentId/slides')
  @UseGuards(OwnerSessionGuard)
  add(@Param('contentId') contentId: string, @Body() body: { position?: number; base64?: string }) {
    return this.media.addSlide(contentId, body.position ?? -1, body.base64 ?? '');
  }

  @Patch(':contentId/slides/reorder')
  @UseGuards(OwnerSessionGuard)
  reorder(@Param('contentId') contentId: string, @Body() body: { assetIds?: unknown }) {
    if (
      !Array.isArray(body.assetIds) ||
      !body.assetIds.every((id): id is string => typeof id === 'string')
    ) {
      throw new BadRequestException('assetIds must be an array of UUID strings');
    }
    return this.media.reorderSlides(contentId, body.assetIds);
  }

  @Delete('slides/:assetId')
  @UseGuards(OwnerSessionGuard)
  remove(@Param('assetId') assetId: string) {
    return this.media.removeSlide(assetId).then(() => ({ deleted: true }));
  }
}
