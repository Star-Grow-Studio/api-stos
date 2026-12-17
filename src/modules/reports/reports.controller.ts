import { Body, Controller, Delete, Get, HttpCode, Param, ParseUUIDPipe, Post, Query, StreamableFile } from '@nestjs/common';

import type { AuthUser } from '../../common/auth/auth-user';
import { CurrentUser } from '../../common/auth/decorators';
import { ClientIp } from '../../common/http/client-ip.decorator';
import { RequirePermissions } from '../access-control/decorators';
import { DownloadReportDto, GenerateReportDto } from './dto';
import { ReportsService } from './reports.service';

const TYPES = {
  PDF: 'application/pdf',
  EXCEL: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
};

@Controller('reports')
export class ReportsController {
  constructor(private readonly reports: ReportsService) {}

  @Get()
  @RequirePermissions('reports:read')
  list(@CurrentUser() user: AuthUser) {
    return this.reports.list(user);
  }

  @Post()
  @RequirePermissions('reports:export')
  generate(@Body() dto: GenerateReportDto, @CurrentUser() user: AuthUser, @ClientIp() ip: string | null) {
    return this.reports.generate(user, dto, ip);
  }

  @Get(':id/download')
  @RequirePermissions('reports:read')
  async download(
    @Param('id', ParseUUIDPipe) id: string,
    @Query() { format }: DownloadReportDto,
    @CurrentUser() user: AuthUser,
    @ClientIp() ip: string | null,
  ) {
    const { data, fileName } = await this.reports.download(user, id, format, ip);
    return new StreamableFile(data, {
      type: TYPES[format],
      disposition: `attachment; filename*=UTF-8''${encodeURIComponent(fileName)}`,
    });
  }

  @Delete(':id')
  @HttpCode(204)
  @RequirePermissions('reports:export')
  remove(@Param('id', ParseUUIDPipe) id: string, @CurrentUser() user: AuthUser, @ClientIp() ip: string | null) {
    return this.reports.remove(user, id, ip);
  }
}
