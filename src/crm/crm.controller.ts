import {
  Body,
  Controller,
  Delete,
  Get,
  Inject,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Query,
  Req,
  Res,
  UseGuards,
} from '@nestjs/common';
import type { Request, Response } from 'express';
import { OwnerSessionGuard } from '../owner/owner-session.guard';
import { CrmService } from './crm.service';

@Controller()
@UseGuards(OwnerSessionGuard)
export class CrmController {
  constructor(@Inject(CrmService) private readonly crm: CrmService) {}

  @Get('settings/preferences')
  publicationPreferences() {
    return this.crm.publicationPreferences();
  }

  @Patch('settings/preferences')
  updatePublicationPreferences(@Body() body: Record<string, unknown>) {
    return this.crm.updatePublicationPreferences(body);
  }

  @Get('dashboard/summary')
  dashboardSummary() {
    return this.crm.dashboardSummary();
  }

  @Get('dashboard/activity')
  dashboardActivity(@Query('limit') limit?: string) {
    return this.crm.dashboardActivity(limit);
  }

  @Get('dashboard/health')
  dashboardHealth() {
    return this.crm.dashboardHealth();
  }

  @Get('content')
  contentList(@Query() query: Record<string, string>) {
    return this.crm.contentList(query);
  }

  @Get('content/:id')
  contentGet(@Param('id', new ParseUUIDPipe()) id: string) {
    return this.crm.contentGet(id);
  }

  @Post('content/:id/rating')
  contentRating(@Param('id', new ParseUUIDPipe()) id: string, @Body() body: Record<string, unknown>) {
    return this.crm.rateContent(id, body);
  }

  @Patch('content/:id')
  contentPatch(
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body() body: Record<string, unknown>,
  ) {
    return this.crm.contentPatch(id, body);
  }

  @Post('content/:id/archive')
  contentArchive(@Param('id', new ParseUUIDPipe()) id: string) {
    return this.crm.contentArchive(id);
  }

  @Post('content/:id/duplicate')
  contentDuplicate(@Param('id', new ParseUUIDPipe()) id: string) {
    return this.crm.contentDuplicate(id);
  }

  @Get('prompts')
  promptList(@Query('category') category?: string) {
    return this.crm.promptList(category);
  }

  @Post('prompts')
  promptCreate(@Body() body: Record<string, unknown>) {
    return this.crm.promptCreate(body);
  }

  @Get('prompts/:id')
  promptGet(@Param('id', new ParseUUIDPipe()) id: string) {
    return this.crm.promptGet(id);
  }

  @Patch('prompts/:id')
  promptPatch(@Param('id', new ParseUUIDPipe()) id: string, @Body() body: Record<string, unknown>) {
    return this.crm.promptPatch(id, body);
  }

  @Delete('prompts/:id')
  promptDelete(@Param('id', new ParseUUIDPipe()) id: string) {
    return this.crm.promptDelete(id);
  }

  @Get('prompts/:id/versions')
  promptVersions(@Param('id', new ParseUUIDPipe()) id: string) {
    return this.crm.promptVersions(id);
  }

  @Post('prompts/:id/versions')
  promptVersion(
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body() body: Record<string, unknown>,
  ) {
    return this.crm.promptCreateVersion(id, body);
  }

  @Post('prompts/:id/activate')
  promptActivate(
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body() body: { versionId?: string },
  ) {
    return this.crm.promptActivate(id, body.versionId);
  }

  @Get('prompts/:id/executions')
  promptExecutions(@Param('id', new ParseUUIDPipe()) id: string) {
    return this.crm.promptExecutions(id);
  }

  @Get('analytics/overview')
  analyticsOverview(@Query('from') from?: string, @Query('to') to?: string) {
    return this.crm.analyticsOverview(from, to);
  }

  @Get('analytics/generation')
  analyticsGeneration(@Query('from') from?: string, @Query('to') to?: string) {
    return this.crm.analyticsGeneration(from, to);
  }

  @Get('analytics/publications')
  analyticsPublications(@Query('from') from?: string, @Query('to') to?: string) {
    return this.crm.analyticsPublications(from, to);
  }

  @Get('events/stream')
  eventStream(@Req() request: Request, @Res() response: Response): void {
    this.crm.eventStream(request, response);
  }

  @Get('notifications')
  notifications(@Query('limit') limit?: string) {
    return this.crm.notifications(limit);
  }

  @Post('notifications/:id/read')
  notificationRead(@Param('id', new ParseUUIDPipe()) id: string) {
    return this.crm.notificationRead(id);
  }

  @Get('activity')
  activity(@Query() query: Record<string, string>) {
    return this.crm.activity(query);
  }
}
