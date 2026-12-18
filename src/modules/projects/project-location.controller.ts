import { Body, Controller, Get, NotFoundException, Param, ParseUUIDPipe, Put } from '@nestjs/common';
import { IsInt, IsLatitude, IsLongitude, Max, Min } from 'class-validator';
import { DataSource } from 'typeorm';
import type { AuthUser } from '../../common/auth/auth-user';
import { CurrentUser } from '../../common/auth/decorators';
import { tenantOf } from '../../common/auth/tenant-of';
import { ClientIp } from '../../common/http/client-ip.decorator';
import { RequirePermissions } from '../access-control/decorators';
import { AuditService } from '../audit/audit.service';
import { ProjectAccessService } from './project-access.service';

export class ProjectLocationDto {
  @IsLatitude() latitude!: number;
  @IsLongitude() longitude!: number;
  @IsInt() @Min(50) @Max(1000) radiusMeters!: number;
}

const COLUMNS = `latitude, longitude, geofence_radius_m AS "radiusMeters"`;

/** Georreferencia del proyecto: centro y radio del perímetro donde se admiten evidencias. */
@Controller('projects/:projectId/location')
export class ProjectLocationController {
  constructor(
    private readonly dataSource: DataSource,
    private readonly access: ProjectAccessService,
    private readonly audit: AuditService,
  ) {}

  @Get()
  @RequirePermissions('projects:read')
  async get(@Param('projectId', ParseUUIDPipe) id: string, @CurrentUser() user: AuthUser) {
    await this.access.assertVisible(user, id);
    const [row] = await this.dataSource.query(
      `SELECT ${COLUMNS} FROM projects WHERE id = $1 AND tenant_id = $2 AND archived_at IS NULL`,
      [id, tenantOf(user)],
    );
    if (!row) throw new NotFoundException('Proyecto no encontrado');
    return row;
  }

  @Put()
  @RequirePermissions('projects:update')
  async set(
    @Param('projectId', ParseUUIDPipe) id: string,
    @Body() dto: ProjectLocationDto,
    @CurrentUser() user: AuthUser,
    @ClientIp() ip: string | null,
  ) {
    await this.access.assertManageable(user, id);
    const tenantId = tenantOf(user);
    // En UPDATE ... RETURNING el driver devuelve `[filas, cantidad]`.
    const [rows] = await this.dataSource.query(
      `UPDATE projects SET latitude = $3, longitude = $4, geofence_radius_m = $5, updated_at = now()
        WHERE id = $1 AND tenant_id = $2 AND archived_at IS NULL RETURNING ${COLUMNS}`,
      [id, tenantId, dto.latitude, dto.longitude, dto.radiusMeters],
    );
    if (!rows[0]) throw new NotFoundException('Proyecto no encontrado');
    await this.audit.log({
      action: 'project.location_updated',
      actorId: user.userId,
      tenantId,
      entityType: 'project',
      entityId: id,
      ip,
      metadata: { ...dto },
    });
    return rows[0];
  }
}
