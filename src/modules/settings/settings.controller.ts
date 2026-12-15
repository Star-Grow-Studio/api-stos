import { Body, Controller, Get, Put } from '@nestjs/common';

import type { AuthUser } from '../../common/auth/auth-user';
import { CurrentUser } from '../../common/auth/decorators';
import { tenantOf } from '../../common/auth/tenant-of';
import { ClientIp } from '../../common/http/client-ip.decorator';
import { RequirePermissions } from '../access-control/decorators';
import { OperationRulesDto, UpdateOrganizationDto } from './dto';
import { SettingsService } from './settings.service';

@Controller('settings')
export class SettingsController {
  constructor(private readonly settings: SettingsService) {}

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
}
