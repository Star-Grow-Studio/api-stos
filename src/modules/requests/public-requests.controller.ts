import { Body, Controller, Get, HttpCode, Param, Post, Sse, UploadedFiles, UseInterceptors } from '@nestjs/common';
import { FilesInterceptor } from '@nestjs/platform-express';
import { Throttle } from '@nestjs/throttler';
import { Public } from '../../common/auth/decorators';
import { ClientIp } from '../../common/http/client-ip.decorator';
import type { UploadedFileLike } from '../files/files.types';
import { ATTACHMENT_RULES } from './attachments';
import { CreateRequestDto, ObservationDto, RequestCodeDto, VerifyCodeDto } from './dto';
import { PublicRequestsService } from './public-requests.service';

/** Portal público: sin sesión, por eso cada escritura y consulta tiene límite por IP. */
@Public()
@Controller('public')
export class PublicRequestsController {
  constructor(private readonly requests: PublicRequestsService) {}

  @Get('portals/:slug')
  portal(@Param('slug') slug: string) {
    return this.requests.portal(slug);
  }

  @Post('portals/:slug/requests')
  @Throttle({ default: { limit: 5, ttl: 60_000 } })
  @UseInterceptors(
    FilesInterceptor('files', ATTACHMENT_RULES.maxFiles, {
      limits: { fileSize: ATTACHMENT_RULES.maxBytes, files: ATTACHMENT_RULES.maxFiles, fields: 10 },
    }),
  )
  create(
    @Param('slug') slug: string,
    @Body() dto: CreateRequestDto,
    @UploadedFiles() files: UploadedFileLike[] | undefined,
    @ClientIp() ip: string | null,
  ) {
    return this.requests.create(slug, dto, files ?? [], ip);
  }

  @Post('portals/:slug/lookup-code')
  @HttpCode(200)
  @Throttle({ default: { limit: 5, ttl: 60_000 } })
  requestCode(@Param('slug') slug: string, @Body() dto: RequestCodeDto) {
    return this.requests.requestCode(slug, dto.email);
  }

  @Post('portals/:slug/lookup')
  @HttpCode(200)
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  verify(@Param('slug') slug: string, @Body() dto: VerifyCodeDto) {
    return this.requests.verifyCode(slug, dto.email, dto.code);
  }

  @Sse('tracking/:code/stream')
  @Throttle({ default: { limit: 20, ttl: 60_000 } })
  watch(@Param('code') code: string) {
    return this.requests.watch(code);
  }

  /** Solo con el enlace privado: el radicado se dicta y se comparte, así que no basta para escribir. */
  @Post('tracking/:token/observations')
  @Throttle({ default: { limit: 5, ttl: 60_000 } })
  @UseInterceptors(
    FilesInterceptor('files', ATTACHMENT_RULES.maxFiles, {
      limits: { fileSize: ATTACHMENT_RULES.maxBytes, files: ATTACHMENT_RULES.maxFiles, fields: 5 },
    }),
  )
  observe(
    @Param('token') token: string,
    @Body() dto: ObservationDto,
    @UploadedFiles() files: UploadedFileLike[] | undefined,
    @ClientIp() ip: string | null,
  ) {
    return this.requests.observe(token, dto, files ?? [], ip);
  }

  @Get('tracking/:code')
  @Throttle({ default: { limit: 30, ttl: 60_000 } })
  track(@Param('code') code: string) {
    return this.requests.track(code);
  }
}
