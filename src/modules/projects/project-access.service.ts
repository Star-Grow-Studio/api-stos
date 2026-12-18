import { ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { DataSource } from 'typeorm';
import type { AuthUser } from '../../common/auth/auth-user';
import { tenantOf } from '../../common/auth/tenant-of';
import { AccessService } from '../access-control/access.service';

/**
 * Qué proyectos alcanza un usuario dentro de su tenant. Con `projects:read-all` son todos;
 * sin él, solo aquellos a los que está asignado, y en solo lectura.
 */
@Injectable()
export class ProjectAccessService {
  constructor(
    private readonly dataSource: DataSource,
    private readonly access: AccessService,
  ) {}

  /** `null` si ve todos; si no, el id de usuario por el que filtrar. */
  async memberFilter(user: AuthUser): Promise<string | null> {
    const access = await this.access.getAccess(user);
    return access?.permissions.includes('projects:read-all') ? null : user.userId;
  }

  /** Un proyecto ajeno responde 404: no se revela que existe. Devuelve si puede cambiarlo. */
  async assertVisible(user: AuthUser, projectId: string): Promise<boolean> {
    const access = await this.access.getAccess(user);
    if (access?.permissions.includes('projects:read-all')) {
      return access.permissions.includes('projects:update');
    }
    const [member] = await this.dataSource.query(
      `SELECT 1 FROM project_members WHERE project_id = $1 AND user_id = $2 AND tenant_id = $3
       UNION ALL
       SELECT 1 FROM assignments WHERE project_id = $1 AND assignee_id = $2 AND tenant_id = $3
          AND status <> 'cancelled'
       LIMIT 1`,
      [projectId, user.userId, tenantOf(user)],
    );
    if (!member) throw new NotFoundException('Proyecto no encontrado');
    return false;
  }

  async assertManageable(user: AuthUser, projectId: string): Promise<void> {
    if (!(await this.assertVisible(user, projectId))) {
      throw new ForbiddenException('Solo puedes consultar este proyecto');
    }
  }
}
