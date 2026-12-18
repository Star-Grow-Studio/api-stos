import { Body, Controller, Get, HttpCode, Param, ParseUUIDPipe, Post } from '@nestjs/common';
import type { AuthUser } from '../../common/auth/auth-user';
import { CurrentUser } from '../../common/auth/decorators';
import { ClientIp } from '../../common/http/client-ip.decorator';
import { RequirePermissions } from '../access-control/decorators';
import { CorrectionsDto, EvidenceCommentDto } from './dto';
import { EvidenceService } from './evidence.service';

@Controller('evidence')
export class EvidenceController {
  constructor(private readonly evidence: EvidenceService) {}

  @Get()
  @RequirePermissions('evidence:read')
  list(@CurrentUser() user: AuthUser) {
    return this.evidence.list(user);
  }

  @Get(':id')
  @RequirePermissions('evidence:read')
  get(@Param('id', ParseUUIDPipe) id: string, @CurrentUser() user: AuthUser) {
    return this.evidence.get(user, id);
  }

  @Post(':id/approve')
  @HttpCode(200)
  @RequirePermissions('evidence:review')
  approve(@Param('id', ParseUUIDPipe) id: string, @CurrentUser() user: AuthUser, @ClientIp() ip: string | null) {
    return this.evidence.approve(user, id, ip);
  }

  @Post(':id/corrections')
  @HttpCode(200)
  @RequirePermissions('evidence:review')
  corrections(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: CorrectionsDto,
    @CurrentUser() user: AuthUser,
    @ClientIp() ip: string | null,
  ) {
    return this.evidence.requestCorrections(user, id, dto, ip);
  }

  @Post(':id/comments')
  @RequirePermissions('evidence:read')
  comment(@Param('id', ParseUUIDPipe) id: string, @Body() dto: EvidenceCommentDto, @CurrentUser() user: AuthUser) {
    return this.evidence.comment(user, id, dto.content);
  }
}
