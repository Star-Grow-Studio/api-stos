import { Body, Controller, Get, HttpCode, Param, ParseUUIDPipe, Post, Put, Query } from '@nestjs/common';
import type { AuthUser } from '../../common/auth/auth-user';
import { CurrentUser } from '../../common/auth/decorators';
import { tenantOf } from '../../common/auth/tenant-of';
import { ClientIp } from '../../common/http/client-ip.decorator';
import { RequirePermissions } from '../access-control/decorators';
import { ChangeRoleDto, ListMembersDto } from './dto';
import { MembersService } from './members.service';

@Controller('users')
export class MembersController {
  constructor(private readonly members: MembersService) {}

  @Get()
  @RequirePermissions('users:read')
  list(@CurrentUser() u: AuthUser, @Query() q: ListMembersDto) {
    return this.members.list(tenantOf(u), u, q);
  }

  /** Roles que el usuario actual puede asignar: alimenta el select de la UI. */
  @Get('roles')
  @RequirePermissions('users:read')
  roles(@CurrentUser() u: AuthUser) {
    return this.members.listAssignableRoles(tenantOf(u), u);
  }

  @Put(':userId/role')
  @RequirePermissions('users:assign-role')
  changeRole(@Param('userId', ParseUUIDPipe) userId: string, @Body() dto: ChangeRoleDto,
             @CurrentUser() u: AuthUser, @ClientIp() ip: string | null) {
    return this.members.changeRole(tenantOf(u), userId, dto.roleCode, u, ip);
  }

  @Post(':userId/deactivate')
  @HttpCode(200)
  @RequirePermissions('users:update')
  deactivate(@Param('userId', ParseUUIDPipe) userId: string, @CurrentUser() u: AuthUser, @ClientIp() ip: string | null) {
    return this.members.deactivate(tenantOf(u), userId, u, ip);
  }

  @Post(':userId/reactivate')
  @HttpCode(200)
  @RequirePermissions('users:update')
  reactivate(@Param('userId', ParseUUIDPipe) userId: string, @CurrentUser() u: AuthUser, @ClientIp() ip: string | null) {
    return this.members.reactivate(tenantOf(u), userId, u, ip);
  }
}