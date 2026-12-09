import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { DataSource, EntityManager } from 'typeorm';
import type { AuthUser } from '../../common/auth/auth-user';
import { AuditService } from '../audit/audit.service';
import { ProjectsRepository } from './projects.repository';

export interface ProjectMemberView {
  userId: string;
  name: string;
  email: string;
  role: string;
  assigned: boolean;
}

/** Responsables y colaboradores del tenant: quienes solo ven los proyectos asignados. */
const CANDIDATES = `
  SELECT u.id AS "userId", trim(concat(u.first_name, ' ', u.last_name)) AS name, u.email,
         r.name AS role, m.user_id IS NOT NULL AS assigned
    FROM tenant_users tu
    JOIN users u ON u.id = tu.user_id
    JOIN roles r ON r.id = tu.role_id
    LEFT JOIN project_members m ON m.user_id = tu.user_id AND m.project_id = $2
   WHERE tu.tenant_id = $1 AND tu.status = 'active'
     AND NOT EXISTS (SELECT 1 FROM role_permissions rp JOIN permissions p ON p.id = rp.permission_id
                      WHERE rp.role_id = tu.role_id AND p.code = 'projects:read-all')
   ORDER BY name, u.email`;

@Injectable()
export class ProjectMembersService {
  constructor(
    private readonly dataSource: DataSource,
    private readonly projects: ProjectsRepository,
    private readonly audit: AuditService,
  ) {}

  async list(tenantId: string, projectId: string): Promise<ProjectMemberView[]> {
    if (!(await this.projects.findById(tenantId, projectId))) {
      throw new NotFoundException('Proyecto no encontrado');
    }
    return this.dataSource.query(CANDIDATES, [tenantId, projectId]);
  }

  /** Reemplaza las asignaciones del proyecto. */
  set(tenantId: string, projectId: string, userIds: string[], actor: AuthUser, ip: string | null) {
    return this.dataSource.transaction(async (tx: EntityManager) => {
      if (!(await this.projects.lockById(tx, tenantId, projectId))) {
        throw new NotFoundException('Proyecto no encontrado');
      }
      const candidates: ProjectMemberView[] = await tx.query(CANDIDATES, [tenantId, projectId]);
      const allowed = new Set(candidates.map((c) => c.userId));
      if (userIds.some((id) => !allowed.has(id))) {
        throw new BadRequestException('Alguno de los usuarios no se puede asignar en esta empresa');
      }
      await tx.query(`DELETE FROM project_members WHERE project_id = $1 AND NOT (user_id = ANY($2::uuid[]))`, [
        projectId,
        userIds,
      ]);
      await tx.query(
        `INSERT INTO project_members (project_id, user_id, tenant_id)
         SELECT $1, unnest($2::uuid[]), $3 ON CONFLICT (project_id, user_id) DO NOTHING`,
        [projectId, userIds, tenantId],
      );
      await this.audit.log(
        {
          action: 'project.members_updated',
          actorId: actor.userId,
          tenantId,
          entityType: 'project',
          entityId: projectId,
          ip,
          metadata: { userIds },
        },
        tx,
      );
      return (await tx.query(CANDIDATES, [tenantId, projectId])) as ProjectMemberView[];
    });
  }
}
