import { Body, Controller, Delete, Get, Param, Put } from '@nestjs/common';

import type { AuthUser } from '../../common/auth/auth-user';
import { CurrentUser } from '../../common/auth/decorators';
import { tenantOf } from '../../common/auth/tenant-of';
import { ClientIp } from '../../common/http/client-ip.decorator';
import { RequirePermissions } from '../access-control/decorators';
import { AppearanceDto, OperationRulesDto, ReportOptionsDto, RolePermissionsDto, UpdateOrganizationDto } from './dto';
import { PermissionsService } from './permissions.service';
import { SettingsService } from './settings.service';

@Controller('settings')
export class SettingsController {
  constructor(
    private readonly settings: SettingsService,
    private readonly permissions: PermissionsService,
  ) {}

  @Get('permissions')
  @RequirePermissions('settings:read')
  matrix(@CurrentUser() user: AuthUser) {
    return this.permissions.matrix(user);
  }

  @Put('permissions/:role')
  @RequirePermissions('settings:update')
  savePermissions(
    @Param('role') role: string,
    @Body() dto: RolePermissionsDto,
    @CurrentUser() user: AuthUser,
    @ClientIp() ip: string | null,
  ) {
    return this.permissions.save(user, role, dto.permissions, ip);
  }

  @Delete('permissions/:role')
  @RequirePermissions('settings:update')
  resetPermissions(@Param('role') role: string, @CurrentUser() user: AuthUser, @ClientIp() ip: string | null) {
    return this.permissions.save(user, role, null, ip);
  }

  @Get('organization')
  @RequirePermissions('settings:read')
  organization(@CurrentUser() user: AuthUser) {
    return this.settings.organization(tenantOf(user));
  }

  @Put('organization')
  @RequirePermissions('settings:update')
  updateOrganization(@Body() dto: UpdateOrganizationDto, @CurrentUser() user: AuthUser, @ClientIp() ip: string | null) {
    return this.settings.updateOrganization(user, dto, ip);
  }

  /** Color principal y tema por defecto de la empresa (los aplica `GET /tenants/:slug/config`). */
  @Get('appearance')
  @RequirePermissions('settings:read')
  appearance(@CurrentUser() user: AuthUser) {
    return this.settings.appearance(tenantOf(user));
  }

  @Put('appearance')
  @RequirePermissions('settings:update')
  updateAppearance(@Body() dto: AppearanceDto, @CurrentUser() user: AuthUser, @ClientIp() ip: string | null) {
    return this.settings.updateAppearance(user, dto, ip);
  }

  @Get('operations')
  @RequirePermissions('settings:read')
  rules(@CurrentUser() user: AuthUser) {
    return this.settings.rules(tenantOf(user));
  }

  @Put('operations')
  @RequirePermissions('settings:update')
  updateRules(@Body() dto: OperationRulesDto, @CurrentUser() user: AuthUser, @ClientIp() ip: string | null) {
    return this.settings.updateRules(user, dto, ip);
  }

  @Get('reports')
  @RequirePermissions('settings:read')
  reportOptions(@CurrentUser() user: AuthUser) {
    return this.settings.reportOptions(tenantOf(user));
  }

  @Put('reports')
  @RequirePermissions('settings:update')
  updateReportOptions(@Body() dto: ReportOptionsDto, @CurrentUser() user: AuthUser, @ClientIp() ip: string | null) {
    return this.settings.updateReportOptions(user, dto, ip);
  }
}
