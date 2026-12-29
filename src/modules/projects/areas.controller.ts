import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Put,
  UploadedFile,
  UseInterceptors,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import type { AuthUser } from '../../common/auth/auth-user';
import { CurrentUser } from '../../common/auth/decorators';
import { tenantOf } from '../../common/auth/tenant-of';
import { ClientIp } from '../../common/http/client-ip.decorator';
import { RequirePermissions } from '../access-control/decorators';
import type { UploadedFileLike } from '../files/files.types';
import { AREA_IMAGE_MAX_BYTES } from './area-image.target';
import { AreasService } from './areas.service';
import { CreateAreaDto, UpdateAreaDto } from './dto/area.dto';
import { ProjectAccessService } from './project-access.service';

/** Áreas de un proyecto: verlas exige ver el proyecto; cambiarlas, poder editarlo. */
@Controller('projects/:projectId/areas')
export class AreasController {
  constructor(
    private readonly areas: AreasService,
    private readonly access: ProjectAccessService,
  ) {}

  @Get()
  @RequirePermissions('projects:read')
  async list(@Param('projectId', ParseUUIDPipe) projectId: string, @CurrentUser() user: AuthUser) {
    await this.access.assertVisible(user, projectId);
    return this.areas.list(tenantOf(user), projectId);
  }

  @Post()
  @RequirePermissions('projects:update')
  async create(
    @Param('projectId', ParseUUIDPipe) projectId: string,
    @Body() dto: CreateAreaDto,
    @CurrentUser() user: AuthUser,
    @ClientIp() ip: string | null,
  ) {
    await this.access.assertManageable(user, projectId);
    return this.areas.create(tenantOf(user), projectId, dto, user, ip);
  }

  @Patch(':areaId')
  @RequirePermissions('projects:update')
  async update(
    @Param('projectId', ParseUUIDPipe) projectId: string,
    @Param('areaId', ParseUUIDPipe) areaId: string,
    @Body() dto: UpdateAreaDto,
    @CurrentUser() user: AuthUser,
    @ClientIp() ip: string | null,
  ) {
    await this.access.assertManageable(user, projectId);
    return this.areas.update(tenantOf(user), projectId, areaId, dto, user, ip);
  }

  @Put(':areaId/image')
  @RequirePermissions('projects:update')
  @UseInterceptors(FileInterceptor('file', { limits: { fileSize: AREA_IMAGE_MAX_BYTES, files: 1 } }))
  async setImage(
    @Param('projectId', ParseUUIDPipe) projectId: string,
    @Param('areaId', ParseUUIDPipe) areaId: string,
    @UploadedFile() file: UploadedFileLike | undefined,
    @CurrentUser() user: AuthUser,
    @ClientIp() ip: string | null,
  ) {
    await this.access.assertManageable(user, projectId);
    return this.areas.setImage(tenantOf(user), projectId, areaId, file, user, ip);
  }

  @Delete(':areaId/image')
  @RequirePermissions('projects:update')
  async removeImage(
    @Param('projectId', ParseUUIDPipe) projectId: string,
    @Param('areaId', ParseUUIDPipe) areaId: string,
    @CurrentUser() user: AuthUser,
    @ClientIp() ip: string | null,
  ) {
    await this.access.assertManageable(user, projectId);
    return this.areas.removeImage(tenantOf(user), projectId, areaId, user, ip);
  }

  @Delete(':areaId')
  @HttpCode(204)
  @RequirePermissions('projects:update')
  async remove(
    @Param('projectId', ParseUUIDPipe) projectId: string,
    @Param('areaId', ParseUUIDPipe) areaId: string,
    @CurrentUser() user: AuthUser,
    @ClientIp() ip: string | null,
  ) {
    await this.access.assertManageable(user, projectId);
    return this.areas.remove(tenantOf(user), projectId, areaId, user, ip);
  }
}
