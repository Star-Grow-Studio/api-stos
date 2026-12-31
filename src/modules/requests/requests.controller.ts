import { Body, Controller, Get, Param, ParseUUIDPipe, Patch, Post, Put, Sse } from '@nestjs/common';
import type { AuthUser } from '../../common/auth/auth-user';
import { CurrentUser } from '../../common/auth/decorators';
import { tenantOf } from '../../common/auth/tenant-of';
import { ClientIp } from '../../common/http/client-ip.decorator';
import { RequireAnyPermission, RequirePermissions } from '../access-control/decorators';
import { AssignmentsService } from '../assignments/assignments.service';
import { ActivityDto, AssignRequestDto, ChangeStatusDto, ConvertDto, PortalDto } from './dto';
import { PortalsService } from './portals.service';
import { RequestsService } from './requests.service';

@Controller('requests')
export class RequestsController {
  constructor(
    private readonly requests: RequestsService,
    private readonly portals: PortalsService,
    private readonly assignments: AssignmentsService,
  ) {}

  @Get()
  @RequirePermissions('requests:read')
  list(@CurrentUser() user: AuthUser) {
    return this.requests.list(user);
  }

  @Sse('stream')
  @RequirePermissions('requests:read')
  stream(@CurrentUser() user: AuthUser) {
    return this.requests.watch(user);
  }

  @Get('portals')
  @RequirePermissions('requests:read')
  listPortals(@CurrentUser() user: AuthUser) {
    return this.portals.list(user);
  }

  @Put('portals/:projectId')
  @RequirePermissions('requests:configure-portal')
  updatePortal(
    @Param('projectId', ParseUUIDPipe) projectId: string,
    @Body() dto: PortalDto,
    @CurrentUser() user: AuthUser,
    @ClientIp() ip: string | null,
  ) {
    return this.portals.update(user, projectId, dto, ip);
  }

  @Get('assignees')
  @RequireAnyPermission('requests:assign', 'requests:convert')
  assignees(@CurrentUser() user: AuthUser) {
    return this.assignments.assignees(tenantOf(user));
  }

  @Get(':id')
  @RequirePermissions('requests:read')
  get(@Param('id', ParseUUIDPipe) id: string, @CurrentUser() user: AuthUser) {
    return this.requests.get(user, id);
  }

  @Patch(':id/status')
  @RequirePermissions('requests:manage')
  status(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: ChangeStatusDto,
    @CurrentUser() user: AuthUser,
    @ClientIp() ip: string | null,
  ) {
    return this.requests.changeStatus(user, id, dto, ip);
  }

  @Patch(':id/assignee')
  @RequirePermissions('requests:assign')
  assign(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: AssignRequestDto,
    @CurrentUser() user: AuthUser,
    @ClientIp() ip: string | null,
  ) {
    return this.requests.assign(user, id, dto.employeeId, ip);
  }

  @Post(':id/activities')
  @RequirePermissions('requests:manage')
  activity(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: ActivityDto,
    @CurrentUser() user: AuthUser,
    @ClientIp() ip: string | null,
  ) {
    return this.requests.addActivity(user, id, dto, ip);
  }

  @Post(':id/convert')
  @RequirePermissions('requests:convert')
  convert(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: ConvertDto,
    @CurrentUser() user: AuthUser,
    @ClientIp() ip: string | null,
  ) {
    return this.requests.convert(user, id, dto, ip);
  }
}
