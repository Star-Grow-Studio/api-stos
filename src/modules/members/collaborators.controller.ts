import { Body, Controller, Get, Param, ParseUUIDPipe, Patch } from '@nestjs/common';
import type { AuthUser } from '../../common/auth/auth-user';
import { CurrentUser } from '../../common/auth/decorators';
import { tenantOf } from '../../common/auth/tenant-of';
import { ClientIp } from '../../common/http/client-ip.decorator';
import { AccessService } from '../access-control/access.service';
import { RequireAnyPermission, RequirePermissions } from '../access-control/decorators';
import { CollaboratorsService } from './collaborators.service';
import { UpdateCollaboratorDto } from './dto';

@Controller('collaborators')
export class CollaboratorsController {
  constructor(
    private readonly collaborators: CollaboratorsService,
    private readonly access: AccessService,
  ) {}

  @Get()
  @RequireAnyPermission('users:read', 'employees:read')
  async list(@CurrentUser() user: AuthUser) {
    const access = await this.access.getAccess(user);
    return this.collaborators.list(tenantOf(user), access?.permissions.includes('employees:read') === true, user);
  }

  @Patch(':userId')
  @RequirePermissions('employees:manage')
  update(
    @Param('userId', ParseUUIDPipe) userId: string,
    @Body() dto: UpdateCollaboratorDto,
    @CurrentUser() user: AuthUser,
    @ClientIp() ip: string | null,
  ) {
    return this.collaborators.update(tenantOf(user), userId, dto, user, ip);
  }
}
