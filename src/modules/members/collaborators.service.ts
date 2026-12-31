import { Injectable, NotFoundException } from '@nestjs/common';
import { DataSource } from 'typeorm';
import type { AuthUser } from '../../common/auth/auth-user';
import { canSql, groupsJsonSql } from '../access-control/groups.sql';
import { AccessService } from '../access-control/access.service';
import { AuditService } from '../audit/audit.service';
import type { UpdateCollaboratorDto } from './dto';

const SELECT = `
  SELECT u.id, u.email, trim(concat(u.first_name, ' ', u.last_name)) AS name, u.phone,
         u.job_title AS "jobTitle", u.specialty, u.avatar_url AS "avatarUrl",
         tu.status, tu.created_at AS "joinedAt", ${groupsJsonSql('tu.id')} AS groups,
         (SELECT max(t.created_at) FROM refresh_tokens t
           WHERE t.user_id = u.id AND t.tenant_id = tu.tenant_id) AS "lastActiveAt",
         coalesce((SELECT json_agg(json_build_object('id', p.id, 'name', p.name, 'code', p.code, 'position', pt.role) ORDER BY p.name)
                     FROM project_members m JOIN projects p ON p.id = m.project_id AND p.archived_at IS NULL
                     LEFT JOIN project_team pt ON pt.project_id = m.project_id AND pt.user_id = m.user_id AND pt.active
                    WHERE m.user_id = u.id AND m.tenant_id = tu.tenant_id
                      AND ($2::uuid[] IS NULL OR m.project_id = ANY($2))), '[]') AS projects,
         -- Tener trabajo en un proyecto también lo deja ver.
         coalesce((SELECT json_agg(json_build_object('id', p.id, 'name', p.name, 'code', p.code) ORDER BY p.name)
                     FROM projects p
                    WHERE p.tenant_id = tu.tenant_id AND p.archived_at IS NULL
                      AND ($2::uuid[] IS NULL OR p.id = ANY($2))
                      AND EXISTS (SELECT 1 FROM assignments w WHERE w.tenant_id = tu.tenant_id AND w.project_id = p.id
                                     AND w.assignee_id = u.id AND w.status <> 'cancelled')), '[]') AS "workProjects",
         ${canSql('tu.id', 'projects:read-all')} AS "seesAllProjects",
         a.active, a.in_progress AS "inProgress", a.completed, a.total
    FROM tenant_users tu
    JOIN users u ON u.id = tu.user_id
    CROSS JOIN LATERAL (
         SELECT count(*) FILTER (WHERE w.status IN ('pending', 'in_progress'))::int AS active,
                count(*) FILTER (WHERE w.status = 'in_progress')::int AS in_progress,
                count(*) FILTER (WHERE w.status = 'completed')::int AS completed,
                count(*) FILTER (WHERE w.status <> 'cancelled')::int AS total
           FROM assignments w JOIN projects p ON p.id = w.project_id AND p.archived_at IS NULL
          WHERE w.tenant_id = tu.tenant_id AND w.assignee_id = u.id
            AND ($2::uuid[] IS NULL OR w.project_id = ANY($2))) a
   WHERE tu.tenant_id = $1`;

/** Ficha operativa de las personas de la empresa: datos de campo, proyectos y carga. */
@Injectable()
export class CollaboratorsService {
  constructor(
    private readonly dataSource: DataSource,
    private readonly audit: AuditService,
    private readonly access: AccessService,
  ) {}

  /** Sin permiso para ver la ficha se omite el teléfono. */
  async list(tenantId: string, withContact: boolean, viewer: AuthUser) {
    const rows: { phone: string | null }[] = await this.dataSource.query(
      `${SELECT} ORDER BY lower(u.first_name), lower(u.last_name)`,
      [tenantId, await this.access.visibleProjects(viewer)],
    );
    return withContact ? rows : rows.map((row) => ({ ...row, phone: null }));
  }

  async update(tenantId: string, userId: string, dto: UpdateCollaboratorDto, actor: AuthUser, ip: string | null) {
    // Solo agrega y quita los proyectos que alcanza quien edita; los demás quedan como estaban.
    const reach = await this.access.visibleProjects(actor);
    await this.dataSource.transaction(async (tx) => {
      const [member] = await tx.query(
        `SELECT 1 FROM tenant_users WHERE tenant_id = $1 AND user_id = $2 FOR UPDATE`,
        [tenantId, userId],
      );
      if (!member) throw new NotFoundException('Usuario no encontrado en este tenant');

      await tx.query(
        `UPDATE users SET phone = coalesce($2, phone), job_title = coalesce($3, job_title),
                specialty = coalesce($4, specialty), updated_at = now() WHERE id = $1`,
        [userId, dto.phone ?? null, dto.jobTitle ?? null, dto.specialty ?? null],
      );
      if (dto.projectIds) {
        await tx.query(
          `DELETE FROM project_members m WHERE m.tenant_id = $1 AND m.user_id = $2 AND ($3::uuid[] IS NULL OR m.project_id = ANY($3))
              AND NOT EXISTS (SELECT 1 FROM project_team t
                               WHERE t.project_id = m.project_id AND t.user_id = m.user_id AND t.active)`,
          [tenantId, userId, reach],
        );
        // Solo proyectos vigentes de la misma empresa; lo demás se ignora.
        await tx.query(
          `INSERT INTO project_members (project_id, user_id, tenant_id)
           SELECT id, $2, tenant_id FROM projects
            WHERE tenant_id = $1 AND id = ANY($3::uuid[]) AND archived_at IS NULL
              AND ($4::uuid[] IS NULL OR id = ANY($4))
           ON CONFLICT (project_id, user_id) DO NOTHING`,
          [tenantId, userId, dto.projectIds, reach],
        );
      }
      await this.audit.log(
        { action: 'member.updated', actorId: actor.userId, tenantId, entityType: 'user', entityId: userId, ip },
        tx,
      );
    });
    const [row] = await this.dataSource.query(`${SELECT} AND u.id = $3`, [tenantId, reach, userId]);
    return row;
  }
}
