import { Controller, Get, Post } from '@nestjs/common';
import type { AuthUser } from '../common/auth/auth-user';
import { CurrentUser } from '../common/auth/decorators';
import { RequireModule, RequirePermissions } from '../modules/access-control/decorators';

@Controller('demo')
export class DemoController {
  @Get('projects')
  @RequireModule('projects')
  @RequirePermissions('projects:read')
  projects(@CurrentUser() u: AuthUser) {
    return { tenantId: u.tenantId, items: [] };
  }

  @Post('projects')
  @RequireModule('projects')
  @RequirePermissions('projects:create')
  createProject() {
    return { created: true };
  }

  @Get('assignments')
  @RequireModule('assignments')
  @RequirePermissions('assignments:read')
  assignments() {
    return { items: [] };
  }

  @Get('platform/tenants')
  @RequirePermissions('tenants:read')
  tenants() {
    return { scope: 'platform' };
  }

  @Get('sin-politica') // sin decoradores: debe dar 403
  noPolicy() {
    return 'no deberías ver esto';
  }
}
