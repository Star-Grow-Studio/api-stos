import { Body, Controller, Delete, Get, HttpCode, Param, ParseUUIDPipe, Post } from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import type { AuthUser } from '../../common/auth/auth-user';
import { CurrentUser } from '../../common/auth/decorators';
import { tenantOf } from '../../common/auth/tenant-of';
import { ClientIp } from '../../common/http/client-ip.decorator';
import { RequirePermissions } from '../access-control/decorators';
import { InviteUserDto } from './dto';
import { InvitationsService } from './invitations.service';

@Controller('users/invitations')
export class InvitationsController {
  constructor(private readonly invitations: InvitationsService) {}

  @Get()
  @RequirePermissions('users:read')
  list(@CurrentUser() u: AuthUser) {
    return this.invitations.list(tenantOf(u));
  }

  /** Trazabilidad: todas las invitaciones, también las aceptadas, vencidas y anuladas. */
  @Get('tracking')
  @RequirePermissions('users:read')
  tracking(@CurrentUser() u: AuthUser) {
    return this.invitations.tracking(tenantOf(u), u);
  }

  @Post()
  @Throttle({ default: { limit: 20, ttl: 60_000 } })
  @RequirePermissions('users:create')
  invite(@Body() dto: InviteUserDto, @CurrentUser() u: AuthUser, @ClientIp() ip: string | null) {
    return this.invitations.invite(tenantOf(u), dto, u, ip);
  }

  @Post(':id/resend')
  @HttpCode(200)
  @Throttle({ default: { limit: 20, ttl: 60_000 } })
  @RequirePermissions('users:create')
  resend(@Param('id', ParseUUIDPipe) id: string, @CurrentUser() u: AuthUser, @ClientIp() ip: string | null) {
    return this.invitations.resend(tenantOf(u), id, u, ip);
  }

  /** Mientras no hay correo: enlace nuevo para entregarlo a mano. */
  @Post(':id/link')
  @HttpCode(200)
  @Throttle({ default: { limit: 20, ttl: 60_000 } })
  @RequirePermissions('users:create')
  createLink(@Param('id', ParseUUIDPipe) id: string, @CurrentUser() u: AuthUser, @ClientIp() ip: string | null) {
    return this.invitations.createLink(tenantOf(u), id, u, ip);
  }

  @Post(':id/again')
  @Throttle({ default: { limit: 20, ttl: 60_000 } })
  @RequirePermissions('users:create')
  inviteAgain(@Param('id', ParseUUIDPipe) id: string, @CurrentUser() u: AuthUser, @ClientIp() ip: string | null) {
    return this.invitations.inviteAgain(tenantOf(u), id, u, ip);
  }

  @Delete(':id')
  @HttpCode(204)
  @RequirePermissions('users:create')
  async revoke(@Param('id', ParseUUIDPipe) id: string, @CurrentUser() u: AuthUser, @ClientIp() ip: string | null) {
    await this.invitations.revoke(tenantOf(u), id, u, ip);
  }
}