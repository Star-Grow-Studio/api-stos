import { Controller, Get, Query } from '@nestjs/common';

import type { AuthUser } from '../../common/auth/auth-user';
import { AuthOnly, CurrentUser } from '../../common/auth/decorators';
import { DashboardService } from './dashboard.service';
import { DashboardQueryDto } from './dto';

/** Cualquiera con sesión en la empresa tiene panel; lo que trae depende de sus permisos. */
@AuthOnly()
@Controller('dashboard')
export class DashboardController {
  constructor(private readonly dashboard: DashboardService) {}

  @Get()
  overview(@CurrentUser() user: AuthUser, @Query() query: DashboardQueryDto) {
    return this.dashboard.overview(user, query);
  }
}
