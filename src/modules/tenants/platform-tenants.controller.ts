import {
  Body,
  Controller,
  Get,
  HttpCode,
  Param,
  Patch,
  Post,
  Put,
  Query,
} from '@nestjs/common';
import type { AuthUser } from '../../common/auth/auth-user';
import { CurrentUser } from '../../common/auth/decorators';
import { ClientIp } from '../../common/http/client-ip.decorator';
import { RequirePermissions } from '../access-control/decorators';
import { InvitationsService } from '../members/invitations.service';
import {
  AvailabilityQueryDto,
  ChangePlanDto,
  CreateTenantDto,
  InitialAdminDto,
  ListTenantsDto,
  QuickCommentsDto,
  StatusReasonDto,
  UpdateTenantDto,
} from './dto';
import { TenantsAdminService } from './tenants-admin.service';

@Controller('platform/tenants')
export class PlatformTenantsController {
  constructor(
    private readonly tenants: TenantsAdminService,
    private readonly invitations: InvitationsService,
  ) {}

  @Get()
  @RequirePermissions('tenants:read')
  list(@Query() q: ListTenantsDto) {
    return this.tenants.list(q);
  }

  @Get('availability')
  @RequirePermissions('tenants:read')
  checkAvailability(@Query() q: AvailabilityQueryDto) {
    return this.tenants.checkAvailability(q.subdomain);
  }

  @Get(':idOrSlug')
  @RequirePermissions('tenants:read')
  get(@Param('idOrSlug') idOrSlug: string) {
    return this.tenants.get(idOrSlug);
  }

  @Post()
  @RequirePermissions('tenants:manage')
  create(
    @Body() dto: CreateTenantDto,
    @CurrentUser() u: AuthUser,
    @ClientIp() ip: string | null,
  ) {
    return this.tenants.create(dto, u, ip);
  }

  @Patch(':idOrSlug')
  @RequirePermissions('tenants:manage')
  patch(
    @Param('idOrSlug') idOrSlug: string,
    @Body() dto: UpdateTenantDto,
    @CurrentUser() u: AuthUser,
    @ClientIp() ip: string | null,
  ) {
    return this.tenants.update(idOrSlug, dto, u, ip);
  }

  @Put(':idOrSlug')
  @RequirePermissions('tenants:manage')
  put(
    @Param('idOrSlug') idOrSlug: string,
    @Body() dto: UpdateTenantDto,
    @CurrentUser() u: AuthUser,
    @ClientIp() ip: string | null,
  ) {
    return this.tenants.update(idOrSlug, dto, u, ip);
  }

  @Put(':idOrSlug/plan')
  @RequirePermissions('tenants:manage')
  changePlan(
    @Param('idOrSlug') idOrSlug: string,
    @Body() dto: ChangePlanDto,
    @CurrentUser() u: AuthUser,
    @ClientIp() ip: string | null,
  ) {
    return this.tenants.changePlan(idOrSlug, dto.planId, u, ip);
  }

  @Get(':idOrSlug/quick-comments')
  @RequirePermissions('tenants:read')
  async quickComments(@Param('idOrSlug') idOrSlug: string) {
    return { comments: await this.tenants.quickComments(idOrSlug) };
  }

  @Put(':idOrSlug/quick-comments')
  @HttpCode(200)
  @RequirePermissions('tenants:manage')
  async updateQuickComments(
    @Param('idOrSlug') idOrSlug: string,
    @Body() dto: QuickCommentsDto,
    @CurrentUser() u: AuthUser,
    @ClientIp() ip: string | null,
  ) {
    return { comments: await this.tenants.updateQuickComments(idOrSlug, dto.comments, u, ip) };
  }

  @Post(':idOrSlug/suspend')
  @HttpCode(200)
  @RequirePermissions('tenants:manage')
  suspend(
    @Param('idOrSlug') idOrSlug: string,
    @Body() dto: StatusReasonDto,
    @CurrentUser() u: AuthUser,
    @ClientIp() ip: string | null,
  ) {
    return this.tenants.changeStatus(idOrSlug, 'suspended', dto.reason, u, ip);
  }

  @Post(':idOrSlug/reactivate')
  @HttpCode(200)
  @RequirePermissions('tenants:manage')
  reactivate(
    @Param('idOrSlug') idOrSlug: string,
    @Body() dto: StatusReasonDto,
    @CurrentUser() u: AuthUser,
    @ClientIp() ip: string | null,
  ) {
    return this.tenants.changeStatus(idOrSlug, 'active', dto.reason, u, ip);
  }

  @Post(':idOrSlug/cancel')
  @HttpCode(200)
  @RequirePermissions('tenants:manage')
  cancel(
    @Param('idOrSlug') idOrSlug: string,
    @Body() dto: StatusReasonDto,
    @CurrentUser() u: AuthUser,
    @ClientIp() ip: string | null,
  ) {
    return this.tenants.changeStatus(idOrSlug, 'cancelled', dto.reason, u, ip);
  }

  @Post(':idOrSlug/admin-invitation')
  @HttpCode(200)
  @RequirePermissions('tenants:manage')
  async inviteAdmin(
    @Param('idOrSlug') idOrSlug: string,
    @Body() dto: InitialAdminDto,
    @CurrentUser() u: AuthUser,
    @ClientIp() ip: string | null,
  ) {
    const id = await this.tenants.resolveTenantId(idOrSlug);
    return this.invitations.inviteTenantAdmin(id, dto.email, u, ip);
  }
}
