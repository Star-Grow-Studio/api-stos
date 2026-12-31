import { Body, Controller, Get, Param, ParseUUIDPipe, Put } from '@nestjs/common';
import { ArrayMaxSize, ArrayUnique, IsArray, IsUUID } from 'class-validator';
import type { AuthUser } from '../../common/auth/auth-user';
import { CurrentUser } from '../../common/auth/decorators';
import { tenantOf } from '../../common/auth/tenant-of';
import { ClientIp } from '../../common/http/client-ip.decorator';
import { RequirePermissions } from '../access-control/decorators';
import { ProjectMembersService } from './project-members.service';

export class SetProjectMembersDto {
  @IsArray()
  @ArrayMaxSize(200)
  @ArrayUnique()
  @IsUUID('all', { each: true })
  userIds: string[];
}

/** Quién está asignado a un proyecto. Solo para quien gestiona todos los proyectos del tenant. */
@Controller('projects/:projectId/members')
export class ProjectMembersController {
  constructor(private readonly members: ProjectMembersService) {}

  @Get()
  @RequirePermissions('projects:read-all', 'projects:manage-team')
  list(@Param('projectId', ParseUUIDPipe) projectId: string, @CurrentUser() user: AuthUser) {
    return this.members.list(tenantOf(user), projectId);
  }

  @Put()
  @RequirePermissions('projects:read-all', 'projects:manage-team')
  set(
    @Param('projectId', ParseUUIDPipe) projectId: string,
    @Body() dto: SetProjectMembersDto,
    @CurrentUser() user: AuthUser,
    @ClientIp() ip: string | null,
  ) {
    return this.members.set(tenantOf(user), projectId, dto.userIds, user, ip);
  }
}
