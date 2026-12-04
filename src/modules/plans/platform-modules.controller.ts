import { Body, Controller, Get, Param, Put } from '@nestjs/common';
import type { AuthUser } from '../../common/auth/auth-user';
import { CurrentUser } from '../../common/auth/decorators';
import { ClientIp } from '../../common/http/client-ip.decorator';
import { RequirePermissions } from '../access-control/decorators';
import { SetModulePlansDto } from './dto';
import { PlatformModulesService } from './platform-modules.service';

@Controller('platform/modules')
export class PlatformModulesController {
  constructor(private readonly modules: PlatformModulesService) {}

  /** Lista compacta de módulos asignables a un plan. */
  @Get()
  @RequirePermissions('plans:read')
  assignable() {
    return this.modules.listAssignable();
  }

  /** Catálogo completo de módulos con permisos y disponibilidad por plan. */
  @Get('catalog')
  @RequirePermissions('plans:read')
  catalog() {
    return this.modules.listCatalog();
  }

  /** Actualiza de forma atómica los planes que incluyen el módulo indicado. */
  @Put(':code/plans')
  @RequirePermissions('plans:manage')
  setPlans(
    @Param('code') code: string,
    @Body() dto: SetModulePlansDto,
    @CurrentUser() user: AuthUser,
    @ClientIp() ip: string | null,
  ) {
    return this.modules.setPlans(code, dto, user, ip);
  }
}
