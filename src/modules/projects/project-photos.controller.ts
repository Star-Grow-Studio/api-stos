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
  UploadedFiles,
  UseInterceptors,
} from '@nestjs/common';
import { FilesInterceptor } from '@nestjs/platform-express';
import type { AuthUser } from '../../common/auth/auth-user';
import { CurrentUser } from '../../common/auth/decorators';
import { tenantOf } from '../../common/auth/tenant-of';
import { ClientIp } from '../../common/http/client-ip.decorator';
import { RequirePermissions } from '../access-control/decorators';
import { FilesService } from '../files/files.service';
import type { FileMetadata, UploadedFileLike } from '../files/files.types';
import { AreasService } from './areas.service';
import { UpdateProjectPhotoDto, UploadProjectPhotoDto } from './dto/project-photo.dto';
import { ProjectAccessService } from './project-access.service';
import { ProjectWorkService } from './project-work.service';
import {
  PROJECT_FILE_TARGET,
  PROJECT_PHOTO_MAX_BYTES,
  PROJECT_PHOTO_MAX_PER_REQUEST,
  PROJECT_PHOTOS,
} from './project-photos.target';

/**
 * Fotos de un proyecto sobre el módulo genérico de archivos. Ver fotos exige poder ver el
 * proyecto; subirlas, cambiarlas o borrarlas exige poder editarlo.
 */
@Controller('projects/:projectId/photos')
export class ProjectPhotosController {
  constructor(
    private readonly files: FilesService,
    private readonly areas: AreasService,
    private readonly access: ProjectAccessService,
    private readonly work: ProjectWorkService,
  ) {}

  private scope(user: AuthUser, projectId: string) {
    return {
      tenantId: tenantOf(user),
      target: PROJECT_FILE_TARGET,
      entityId: projectId,
      collection: PROJECT_PHOTOS,
    };
  }

  @Get()
  @RequirePermissions('projects:read')
  async list(@Param('projectId', ParseUUIDPipe) projectId: string, @CurrentUser() user: AuthUser) {
    await this.access.assertVisible(user, projectId);
    return this.files.list(this.scope(user, projectId));
  }

  @Post()
  @RequirePermissions('projects:update')
  @UseInterceptors(
    FilesInterceptor('files', PROJECT_PHOTO_MAX_PER_REQUEST, {
      limits: { fileSize: PROJECT_PHOTO_MAX_BYTES, files: PROJECT_PHOTO_MAX_PER_REQUEST },
    }),
  )
  async upload(
    @Param('projectId', ParseUUIDPipe) projectId: string,
    @UploadedFiles() files: UploadedFileLike[] | undefined,
    @Body() dto: UploadProjectPhotoDto,
    @CurrentUser() user: AuthUser,
    @ClientIp() ip: string | null,
  ) {
    await this.access.assertManageable(user, projectId);
    if (dto.areaId) await this.areas.assertBelongs(tenantOf(user), projectId, dto.areaId);
    const uploaded = await this.files.upload(this.scope(user, projectId), files ?? [], definedOnly(dto), user, ip);
    await this.work.recordPhotos(tenantOf(user), projectId, uploaded.length, user);
    return uploaded;
  }

  @Patch(':fileId')
  @RequirePermissions('projects:update')
  async update(
    @Param('projectId', ParseUUIDPipe) projectId: string,
    @Param('fileId', ParseUUIDPipe) fileId: string,
    @Body() dto: UpdateProjectPhotoDto,
    @CurrentUser() user: AuthUser,
    @ClientIp() ip: string | null,
  ) {
    await this.access.assertManageable(user, projectId);
    if (dto.areaId) await this.areas.assertBelongs(tenantOf(user), projectId, dto.areaId);
    // Al reasignar el área se descarta la etiqueta de texto de las fotos antiguas.
    const patch = { ...dto, ...(dto.areaId !== undefined ? { area: null } : {}) };
    return this.files.updateMetadata(this.scope(user, projectId), fileId, patch, user, ip);
  }

  @Delete(':fileId')
  @HttpCode(204)
  @RequirePermissions('projects:update')
  async remove(
    @Param('projectId', ParseUUIDPipe) projectId: string,
    @Param('fileId', ParseUUIDPipe) fileId: string,
    @CurrentUser() user: AuthUser,
    @ClientIp() ip: string | null,
  ) {
    await this.access.assertManageable(user, projectId);
    await this.files.remove(this.scope(user, projectId), fileId, user, ip);
  }
}

function definedOnly(dto: UploadProjectPhotoDto): FileMetadata {
  const metadata: FileMetadata = {};
  for (const [key, value] of Object.entries(dto)) {
    if (typeof value === 'string' && value.trim()) metadata[key] = value.trim();
  }
  return metadata;
}
