import { Body, Controller, Delete, Get, HttpCode, NotFoundException, Param, ParseUUIDPipe, Post } from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';

import type { AuthUser } from '../../common/auth/auth-user';
import { AuthOnly, CurrentUser } from '../../common/auth/decorators';
import { AuthService } from './auth.service';
import { TwoFactorCodeDto, TwoFactorDisableDto, TwoFactorSetupDto } from './dto';
import { TwoFactorService } from './two-factor.service';

/** Seguridad de la propia cuenta: sesiones abiertas y verificación en dos pasos. */
@AuthOnly()
@Controller('auth')
export class SecurityController {
  constructor(
    private readonly auth: AuthService,
    private readonly twoFactor: TwoFactorService,
  ) {}

  @Get('sessions')
  sessionsList(@CurrentUser() user: AuthUser) {
    return this.auth.listSessions(user);
  }

  @HttpCode(204)
  @Post('sessions/revoke-others')
  async revokeOthers(@CurrentUser() user: AuthUser) {
    await this.auth.revokeOtherSessions(user);
  }

  @HttpCode(204)
  @Delete('sessions/:id')
  async revoke(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string) {
    if (!(await this.auth.revokeOwnSession(user, id))) throw new NotFoundException('Esa sesión ya no está activa');
  }

  @Get('2fa')
  status(@CurrentUser() user: AuthUser) {
    return this.twoFactor.status(user.userId);
  }

  @Throttle({ default: { limit: 5, ttl: 60_000 } })
  @HttpCode(200)
  @Post('2fa/setup')
  setup(@CurrentUser() user: AuthUser, @Body() dto: TwoFactorSetupDto) {
    return this.twoFactor.setup(user.userId, dto.password);
  }

  @Throttle({ default: { limit: 5, ttl: 60_000 } })
  @HttpCode(200)
  @Post('2fa/enable')
  enable(@CurrentUser() user: AuthUser, @Body() dto: TwoFactorCodeDto) {
    return this.twoFactor.enable(user.userId, dto.code);
  }

  @Throttle({ default: { limit: 5, ttl: 60_000 } })
  @HttpCode(204)
  @Post('2fa/disable')
  async disable(@CurrentUser() user: AuthUser, @Body() dto: TwoFactorDisableDto) {
    await this.twoFactor.disable(user.userId, dto.password, dto.code);
  }
}
