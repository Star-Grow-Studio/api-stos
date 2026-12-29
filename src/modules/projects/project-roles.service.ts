import { ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { DataSource, EntityManager } from 'typeorm';
import type { AuthUser } from '../../common/auth/auth-user';
import { AuditService } from '../audit/audit.service';
import type { UpdateProjectRoleDto } from './dto/project-work.dto';
import { ProjectsRepository } from './projects.repository';

export interface ProjectRoleView {
  id: string;
  name: string;
  active: boolean;
  /** Integrantes e invitaciones pendientes que lo tienen. */
  people: number;
}

/** Con los que empieza cada proyecto; después los administra quien lo gestiona. */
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

/** Cargos de cada proyecto. Dicen qué hace la persona en él; no dan permisos: eso es el rol de su cuenta. */
@Injectable()
export class ProjectRolesService {
  constructor(
    private readonly dataSource: DataSource,
    private readonly projects: ProjectsRepository,
    private readonly audit: AuditService,
  ) {}

  /** Todos, también los desactivados. */
  async list(tenantId: string, projectId: string): Promise<ProjectRoleView[]> {
    if (!(await this.projects.findById(tenantId, projectId))) throw new NotFoundException('Proyecto no encontrado');
    await this.ensureDefaults(this.dataSource.manager, tenantId, projectId);
    return this.read(this.dataSource.manager, projectId);
  }

  create(tenantId: string, projectId: string, name: string, actor: AuthUser, ip: string | null) {
    return this.inProject(tenantId, projectId, async (tx) => {
      await this.assertFree(tx, projectId, name);
      const [role] = await tx.query(
        `INSERT INTO project_roles (tenant_id, project_id, name) VALUES ($1, $2, $3) RETURNING id`,
        [tenantId, projectId, name],
      );
      await this.log(tx, 'project_role.created', tenantId, role.id, actor, ip, { projectId, name });
    });
  }

  /** Al renombrar, el equipo y las invitaciones que ya lo usan pasan al nombre nuevo. */
  update(
    tenantId: string,
    projectId: string,
    id: string,
    dto: UpdateProjectRoleDto,
    actor: AuthUser,
    ip: string | null,
  ) {
    return this.inProject(tenantId, projectId, async (tx) => {
      const roles = await this.read(tx, projectId);
      const current = this.require(roles, id);
      const next = { name: dto.name ?? current.name, active: dto.active ?? current.active };
      if (next.name === current.name && next.active === current.active) return;
      if (current.active && !next.active) this.assertNotLast(roles, id);

      if (next.name !== current.name) {
        await this.assertFree(tx, projectId, next.name, id);
        for (const table of ['project_team', 'project_invitations']) {
          await tx.query(`UPDATE ${table} SET role = $3 WHERE project_id = $1 AND lower(role) = lower($2)`, [
            projectId,
            current.name,
            next.name,
          ]);
        }
      }
      await tx.query(`UPDATE project_roles SET name = $2, active = $3 WHERE id = $1`, [id, next.name, next.active]);
      await this.log(tx, 'project_role.updated', tenantId, id, actor, ip, {
        projectId,
        before: { name: current.name, active: current.active },
        after: next,
      });
    });
  }

  /** Solo si nadie lo tiene; en uso, se desactiva. */
  remove(tenantId: string, projectId: string, id: string, actor: AuthUser, ip: string | null) {
    return this.inProject(tenantId, projectId, async (tx) => {
      const roles = await this.read(tx, projectId);
      const role = this.require(roles, id);
      if (role.people) {
        throw new ConflictException('Alguien tiene este cargo. Cámbiaselo antes de quitarlo, o desactívalo.');
      }
      if (role.active) this.assertNotLast(roles, id);
      await tx.query(`DELETE FROM project_roles WHERE id = $1`, [id]);
      await this.log(tx, 'project_role.deleted', tenantId, id, actor, ip, { projectId, name: role.name });
    });
  }

  /** Con el proyecto bloqueado, dos cambios a la vez no pueden dejarlo sin cargos. Responde con la lista. */
  private inProject(tenantId: string, projectId: string, work: (tx: EntityManager) => Promise<void>) {
    return this.dataSource.transaction(async (tx): Promise<ProjectRoleView[]> => {
      if (!(await this.projects.lockById(tx, tenantId, projectId))) {
        throw new NotFoundException('Proyecto no encontrado');
      }
      await this.ensureDefaults(tx, tenantId, projectId);
      await work(tx);
      return this.read(tx, projectId);
    });
  }

  private read(db: EntityManager, projectId: string): Promise<ProjectRoleView[]> {
    return db.query(
      `SELECT r.id, r.name, r.active,
              ((SELECT count(*) FROM project_team m
                 WHERE m.project_id = r.project_id AND m.active AND lower(m.role) = lower(r.name))
             + (SELECT count(*) FROM project_invitations pi JOIN invitations i ON i.id = pi.invitation_id
                 WHERE pi.project_id = r.project_id AND lower(pi.role) = lower(r.name)
                   AND i.accepted_at IS NULL AND i.revoked_at IS NULL))::int AS people
         FROM project_roles r WHERE r.project_id = $1 ORDER BY r.position, r.created_at, r.name`,
      [projectId],
    );
  }

  private require(roles: ProjectRoleView[], id: string): ProjectRoleView {
    const role = roles.find((r) => r.id === id);
    if (!role) throw new NotFoundException('Cargo no encontrado');
    return role;
  }

  private assertNotLast(roles: ProjectRoleView[], id: string): void {
    if (!roles.some((r) => r.active && r.id !== id)) {
      throw new ConflictException('El proyecto necesita al menos un cargo activo');
    }
  }

  private async assertFree(tx: EntityManager, projectId: string, name: string, exceptId: string | null = null) {
    const [taken] = await tx.query(
      `SELECT active FROM project_roles
        WHERE project_id = $1 AND lower(name) = lower($2) AND ($3::uuid IS NULL OR id <> $3)`,
      [projectId, name, exceptId],
    );
    if (taken) {
      throw new ConflictException(
        taken.active
          ? 'Ya existe un cargo con ese nombre en este proyecto'
          : 'Ya existe un cargo con ese nombre, pero está desactivado. Actívalo para usarlo.',
      );
    }
  }

  private async ensureDefaults(db: EntityManager, tenantId: string, projectId: string): Promise<void> {
    await db.query(
      `INSERT INTO project_roles (tenant_id, project_id, name, position)
       SELECT $1::uuid, $2::uuid, d.name, d.position FROM unnest($3::text[]) WITH ORDINALITY AS d(name, position)
        WHERE NOT EXISTS (SELECT 1 FROM project_roles WHERE project_id = $2::uuid)
       ON CONFLICT DO NOTHING`,
      [tenantId, projectId, DEFAULT_ROLES],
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
