import { Body, Controller, Delete, Get, Param, ParseUUIDPipe, Patch, Post, Put } from '@nestjs/common';
import type { AuthUser } from '../../common/auth/auth-user';
import { CurrentUser } from '../../common/auth/decorators';
import { tenantOf } from '../../common/auth/tenant-of';
import { Throttle } from '@nestjs/throttler';
import { ClientIp } from '../../common/http/client-ip.decorator';
import { RequirePermissions } from '../access-control/decorators';
import {
  CreateProjectRoleDto,
  CreateTasksDto,
  ImportWorkDto,
  InviteToTeamDto,
  SetTeamDto,
  UpdateProjectRoleDto,
  UpdateTaskDto,
} from './dto/project-work.dto';
import { ProjectAccessService } from './project-access.service';
import { ProjectRolesService } from './project-roles.service';
import { ProjectWorkService } from './project-work.service';

/** Equipo, tareas y actividad. Cada cambio responde con el estado completo. */
@Controller('projects/:projectId')
export class ProjectWorkController {
  constructor(
    private readonly work: ProjectWorkService,
    private readonly access: ProjectAccessService,
  ) {}

  @Get('work')
  @RequirePermissions('projects:read')
  async get(@Param('projectId', ParseUUIDPipe) projectId: string, @CurrentUser() user: AuthUser) {
    await this.access.assertVisible(user, projectId);
    const actions = await this.access.actions(user, projectId);
    return this.work.get(tenantOf(user), projectId, actions.includes('projects:manage-team'));
  }

  /** Traslada lo que quedó en un navegador. Solo tiene efecto en un proyecto que nunca tuvo equipo ni tareas. */
  @Post('work/import')
  @RequirePermissions('projects:update')
  async importWork(
    @Param('projectId', ParseUUIDPipe) projectId: string,
    @Body() dto: ImportWorkDto,
    @CurrentUser() user: AuthUser,
    @ClientIp() ip: string | null,
  ) {
    await this.access.assertCan(user, projectId);
    return this.work.importWork(tenantOf(user), projectId, dto, user, ip);
  }

  @Put('team')
  @RequirePermissions('projects:manage-team')
  async setTeam(
    @Param('projectId', ParseUUIDPipe) projectId: string,
    @Body() dto: SetTeamDto,
    @CurrentUser() user: AuthUser,
    @ClientIp() ip: string | null,
  ) {
    await this.access.assertCan(user, projectId, 'projects:manage-team');
    return this.work.setTeam(tenantOf(user), projectId, dto.members, user, ip);
  }

  @Post('team/invitations')
  @Throttle({ default: { limit: 20, ttl: 60_000 } })
  @RequirePermissions('projects:manage-team', 'users:create')
  async invite(
    @Param('projectId', ParseUUIDPipe) projectId: string,
    @Body() dto: InviteToTeamDto,
    @CurrentUser() user: AuthUser,
    @ClientIp() ip: string | null,
  ) {
    await this.access.assertCan(user, projectId, 'projects:manage-team');
    return this.work.invite(tenantOf(user), projectId, dto, user, ip);
  }

  @Delete('team/invitations/:invitationId')
  @RequirePermissions('projects:manage-team', 'users:create')
  async removeInvitation(
    @Param('projectId', ParseUUIDPipe) projectId: string,
    @Param('invitationId', ParseUUIDPipe) invitationId: string,
    @CurrentUser() user: AuthUser,
    @ClientIp() ip: string | null,
  ) {
    await this.access.assertCan(user, projectId, 'projects:manage-team');
    return this.work.removeInvitation(tenantOf(user), projectId, invitationId, user, ip);
  }

  @Post('tasks')
  @RequirePermissions('projects:add-tasks')
  async createTasks(
    @Param('projectId', ParseUUIDPipe) projectId: string,
    @Body() dto: CreateTasksDto,
    @CurrentUser() user: AuthUser,
    @ClientIp() ip: string | null,
  ) {
    await this.access.assertCan(user, projectId, 'projects:add-tasks');
    return this.work.createTasks(tenantOf(user), projectId, dto.tasks, user, ip);
  }

  @Patch('tasks/:taskId')
  @RequirePermissions('projects:edit-tasks')
  async updateTask(
    @Param('projectId', ParseUUIDPipe) projectId: string,
    @Param('taskId', ParseUUIDPipe) taskId: string,
    @Body() dto: UpdateTaskDto,
    @CurrentUser() user: AuthUser,
    @ClientIp() ip: string | null,
  ) {
    await this.access.assertCan(user, projectId, 'projects:edit-tasks');
    return this.work.updateTask(tenantOf(user), projectId, taskId, dto, user, ip);
  }

  @Delete('tasks/:taskId')
  @RequirePermissions('projects:edit-tasks')
  async removeTask(
    @Param('projectId', ParseUUIDPipe) projectId: string,
    @Param('taskId', ParseUUIDPipe) taskId: string,
    @CurrentUser() user: AuthUser,
    @ClientIp() ip: string | null,
  ) {
    await this.access.assertCan(user, projectId, 'projects:edit-tasks');
    return this.work.removeTask(tenantOf(user), projectId, taskId, user, ip);
  }
}

/** Cargos de un proyecto. Cada cambio responde con la lista completa. */
@Controller('projects/:projectId/roles')
export class ProjectRolesController {
  constructor(
    private readonly roles: ProjectRolesService,
    private readonly access: ProjectAccessService,
  ) {}

  @Get()
  @RequirePermissions('projects:read')
  async list(@Param('projectId', ParseUUIDPipe) projectId: string, @CurrentUser() user: AuthUser) {
    await this.access.assertVisible(user, projectId);
    return this.roles.list(tenantOf(user), projectId);
  }

  @Post()
  @RequirePermissions('projects:manage-team')
  async create(
    @Param('projectId', ParseUUIDPipe) projectId: string,
    @Body() dto: CreateProjectRoleDto,
    @CurrentUser() user: AuthUser,
    @ClientIp() ip: string | null,
  ) {
    await this.access.assertCan(user, projectId, 'projects:manage-team');
    return this.roles.create(tenantOf(user), projectId, dto.name, user, ip);
  }

  @Patch(':roleId')
  @RequirePermissions('projects:manage-team')
  async update(
    @Param('projectId', ParseUUIDPipe) projectId: string,
    @Param('roleId', ParseUUIDPipe) roleId: string,
    @Body() dto: UpdateProjectRoleDto,
    @CurrentUser() user: AuthUser,
    @ClientIp() ip: string | null,
  ) {
    await this.access.assertCan(user, projectId, 'projects:manage-team');
    return this.roles.update(tenantOf(user), projectId, roleId, dto, user, ip);
  }

  @Delete(':roleId')
  @RequirePermissions('projects:manage-team')
  async remove(
    @Param('projectId', ParseUUIDPipe) projectId: string,
    @Param('roleId', ParseUUIDPipe) roleId: string,
    @CurrentUser() user: AuthUser,
    @ClientIp() ip: string | null,
  ) {
    await this.access.assertCan(user, projectId, 'projects:manage-team');
    return this.roles.remove(tenantOf(user), projectId, roleId, user, ip);
  }
}
