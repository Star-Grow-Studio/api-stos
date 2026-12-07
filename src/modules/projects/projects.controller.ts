import { Body, Controller, Delete, Get, Param, ParseUUIDPipe, Patch, Post, Query } from '@nestjs/common';
import type { AuthUser } from '../../common/auth/auth-user';
import { CurrentUser } from '../../common/auth/decorators';
import { tenantOf } from '../../common/auth/tenant-of';
import { ClientIp } from '../../common/http/client-ip.decorator';
import { RequirePermissions } from '../access-control/decorators';
import { CreateProjectDto, ListProjectsDto, UpdateProjectDto } from './dto';
import { ProjectsService } from './projects.service';

@Controller('projects')
export class ProjectsController {
  constructor(private readonly projects: ProjectsService) {}

  @Get()
  @RequirePermissions('projects:read')
  list(@CurrentUser() user: AuthUser, @Query() query: ListProjectsDto) {
    return this.projects.list(tenantOf(user), query);
  }

  /** KPIs del tenant. Declarado antes de `:id` para que no se interprete como un id. */
  @Get('summary')
  @RequirePermissions('projects:read')
  summary(@CurrentUser() user: AuthUser) {
    return this.projects.summary(tenantOf(user));
  }

  /** Valores distintos de cliente y responsable, para poblar filtros. */
  @Get('facets')
  @RequirePermissions('projects:read')
  facets(@CurrentUser() user: AuthUser) {
    return this.projects.facets(tenantOf(user));
  }

  @Get(':id')
  @RequirePermissions('projects:read')
  get(@Param('id', ParseUUIDPipe) id: string, @CurrentUser() user: AuthUser) {
    return this.projects.get(tenantOf(user), id);
  }

  @Post()
  @RequirePermissions('projects:create')
  create(
    @Body() dto: CreateProjectDto,
    @CurrentUser() user: AuthUser,
    @ClientIp() ip: string | null,
  ) {
    return this.projects.create(tenantOf(user), dto, user, ip);
  }

  @Patch(':id')
  @RequirePermissions('projects:update')
  update(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: UpdateProjectDto,
    @CurrentUser() user: AuthUser,
    @ClientIp() ip: string | null,
  ) {
    return this.projects.update(tenantOf(user), id, dto, user, ip);
  }

  @Delete(':id')
  @RequirePermissions('projects:archive')
  archive(
    @Param('id', ParseUUIDPipe) id: string,
    @CurrentUser() user: AuthUser,
    @ClientIp() ip: string | null,
  ) {
    return this.projects.archive(tenantOf(user), id, user, ip);
  }
}
