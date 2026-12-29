import { Body, Controller, Delete, Get, HttpCode, Param, ParseUUIDPipe, Patch, Post, Put } from '@nestjs/common';
import type { AuthUser } from '../../common/auth/auth-user';
import { CurrentUser } from '../../common/auth/decorators';
import { tenantOf } from '../../common/auth/tenant-of';
import { ClientIp } from '../../common/http/client-ip.decorator';
import { RequireAnyPermission, RequirePermissions } from '../access-control/decorators';
import { ChangeGroupMembersDto, CreateGroupDto, UpdateGroupDto } from './dto';
import { GroupsService } from './groups.service';

@Controller('groups')
export class GroupsController {
  constructor(private readonly groups: GroupsService) {}

  @Get()
  @RequireAnyPermission('users:read', 'users:create', 'users:manage-groups')
  list(@CurrentUser() u: AuthUser) {
    return this.groups.list(tenantOf(u), u);
  }

  @Post()
  @RequirePermissions('users:manage-groups')
  create(@Body() dto: CreateGroupDto, @CurrentUser() u: AuthUser, @ClientIp() ip: string | null) {
    return this.groups.create(tenantOf(u), dto, u, ip);
  }

  @Patch(':id')
  @RequirePermissions('users:manage-groups')
  update(@Param('id', ParseUUIDPipe) id: string, @Body() dto: UpdateGroupDto,
         @CurrentUser() u: AuthUser, @ClientIp() ip: string | null) {
    return this.groups.update(tenantOf(u), id, dto, u, ip);
  }

  @Delete(':id')
  @HttpCode(204)
  @RequirePermissions('users:manage-groups')
  async remove(@Param('id', ParseUUIDPipe) id: string, @CurrentUser() u: AuthUser, @ClientIp() ip: string | null) {
    await this.groups.remove(tenantOf(u), id, u, ip);
  }

  @Put(':id/members')
  @RequirePermissions('users:assign-role')
  changeMembers(@Param('id', ParseUUIDPipe) id: string, @Body() dto: ChangeGroupMembersDto,
                @CurrentUser() u: AuthUser, @ClientIp() ip: string | null) {
    return this.groups.changeMembers(tenantOf(u), id, dto, u, ip);
  }
}
