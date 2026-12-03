import { Body, Controller, Get, HttpCode, Post, Query } from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import type { AuthUser } from '../../common/auth/auth-user';
import { AuthOnly, CurrentUser, Public } from '../../common/auth/decorators';
import { ClientIp } from '../../common/http/client-ip.decorator';
import { InvitationsService } from '../members/invitations.service';
import { AuthService } from './auth.service';
import { AcceptInvitationDto, InvitationTokenDto } from './invitations-auth.dto';

@Controller('auth/invitations')
export class InvitationsAuthController {
  constructor(
    private readonly invitations: InvitationsService,
    private readonly auth: AuthService,
  ) {}

  @Public()
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  @Get('preview')
  preview(@Query() q: InvitationTokenDto) {
    return this.invitations.preview(q.token);
  }

  /** Para correos SIN cuenta: crea la cuenta y devuelve la misma respuesta que el login. */
  @Public()
  @Throttle({ default: { limit: 5, ttl: 60_000 } })
  @HttpCode(200)
  @Post('accept')
  async accept(@Body() dto: AcceptInvitationDto, @ClientIp() ip: string | null) {
    const { userId } = await this.invitations.acceptNew(dto, ip);
    return this.auth.openSessionForUserId(userId);
  }

  /** Para correos CON cuenta: el usuario ya inició sesión. */
  @AuthOnly()
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  @HttpCode(200)
  @Post('claim')
  async claim(@CurrentUser() u: AuthUser, @Body() dto: InvitationTokenDto, @ClientIp() ip: string | null) {
    const joined = await this.invitations.claim(u, dto.token, ip);
    return { ...joined, contexts: await this.auth.listContexts(u.userId) };
  }
}