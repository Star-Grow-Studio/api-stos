import { ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { DataSource, EntityManager } from 'typeorm';
import type { AuthUser } from '../../common/auth/auth-user';
import { AuditService } from '../audit/audit.service';
import type { UpdateProjectRoleDto } from './dto/project-work.dto';

export interface ProjectRoleView {
  id: string;
  name: string;
  active: boolean;
}

/** Con los que empieza cada empresa; después los administra ella. */
const DEFAULT_ROLES = [
  'Responsable del proyecto',
  'Coordinación técnica',
  'Supervisión de obra',
  'Residente de obra',
  'Seguridad y SST',
  'Control de calidad',
  'Especialista técnico',
  'Colaborador de campo',
];

/** Tipos de colaborador que se usan al armar el equipo de un proyecto. No dan permisos. */
@Injectable()
export class ProjectRolesService {
  constructor(
    private readonly dataSource: DataSource,
    private readonly audit: AuditService,
  ) {}

  /** Todos, también los desactivados. */
  async list(tenantId: string): Promise<ProjectRoleView[]> {
    await this.ensureDefaults(this.dataSource.manager, tenantId);
    return this.dataSource.query(
      `SELECT id, name, active FROM project_roles WHERE tenant_id = $1 ORDER BY position, created_at, name`,
      [tenantId],
    );
  }

  create(tenantId: string, name: string, actor: AuthUser, ip: string | null): Promise<ProjectRoleView> {
    return this.dataSource.transaction(async (tx) => {
      await this.ensureDefaults(tx, tenantId);
      await this.assertFree(tx, tenantId, name);
      const [role] = await tx.query(
        `INSERT INTO project_roles (tenant_id, name) VALUES ($1, $2)
         ON CONFLICT DO NOTHING RETURNING id, name, active`,
        [tenantId, name],
      );
      if (!role) throw new ConflictException('Ya existe un tipo de colaborador con ese nombre');
      await this.log(tx, 'project_role.created', tenantId, role.id, actor, ip, { name });
      return role as ProjectRoleView;
    });
  }

  /** Al renombrar, los equipos que ya lo usan muestran el nombre nuevo. */
  update(tenantId: string, id: string, dto: UpdateProjectRoleDto, actor: AuthUser, ip: string | null) {
    return this.dataSource.transaction(async (tx): Promise<ProjectRoleView> => {
      const [current]: ProjectRoleView[] = await tx.query(
        `SELECT id, name, active FROM project_roles WHERE id = $1 AND tenant_id = $2 FOR UPDATE`,
        [id, tenantId],
      );
      if (!current) throw new NotFoundException('Tipo de colaborador no encontrado');
      const next = { id, name: dto.name ?? current.name, active: dto.active ?? current.active };
      if (next.name === current.name && next.active === current.active) return current;

      if (next.name !== current.name) {
        await this.assertFree(tx, tenantId, next.name, id);
        await tx.query(`UPDATE project_team SET role = $3 WHERE tenant_id = $1 AND lower(role) = lower($2)`, [
          tenantId,
          current.name,
          next.name,
        ]);
        await tx.query(
          `UPDATE project_invitations pi SET role = $3 FROM projects p
            WHERE p.id = pi.project_id AND p.tenant_id = $1 AND lower(pi.role) = lower($2)`,
          [tenantId, current.name, next.name],
        );
      }
      await tx.query(`UPDATE project_roles SET name = $2, active = $3 WHERE id = $1`, [id, next.name, next.active]);
      await this.log(tx, 'project_role.updated', tenantId, id, actor, ip, { before: current, after: next });
      return next;
    });
  }

  private async assertFree(tx: EntityManager, tenantId: string, name: string, exceptId: string | null = null) {
    const [taken] = await tx.query(
      `SELECT active FROM project_roles
        WHERE tenant_id = $1 AND lower(name) = lower($2) AND ($3::uuid IS NULL OR id <> $3)`,
      [tenantId, name, exceptId],
    );
    if (taken) {
      throw new ConflictException(
        taken.active
          ? 'Ya existe un tipo de colaborador con ese nombre'
          : 'Ya existe un tipo de colaborador con ese nombre, pero está desactivado. Actívalo para usarlo.',
      );
    }
  }

  private async ensureDefaults(db: EntityManager, tenantId: string): Promise<void> {
    await db.query(
      `INSERT INTO project_roles (tenant_id, name, position)
       SELECT $1::uuid, d.name, d.position FROM unnest($2::text[]) WITH ORDINALITY AS d(name, position)
        WHERE NOT EXISTS (SELECT 1 FROM project_roles WHERE tenant_id = $1::uuid)
       ON CONFLICT DO NOTHING`,
      [tenantId, DEFAULT_ROLES],
    );
  }

  private log(
    tx: EntityManager,
    action: string,
    tenantId: string,
    id: string,
    actor: AuthUser,
    ip: string | null,
    metadata: Record<string, unknown>,
  ) {
    return this.audit.log(
      { action, actorId: actor.userId, tenantId, entityType: 'project_role', entityId: id, ip, metadata },
      tx,
    );
  }
}
