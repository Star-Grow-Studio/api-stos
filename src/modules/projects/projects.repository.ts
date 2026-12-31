import { Injectable } from '@nestjs/common';
import { DataSource, EntityManager } from 'typeorm';
import { escapeLike, WhereBuilder } from '../../common/db-utils';
import { TODAY_SQL } from '../assignments/today';
import type { Reach } from '../access-control/project-reach';
import {
  PROJECT_SORT_COLUMNS,
  PROJECT_STATUSES,
  type ProjectStatus,
} from './constants/project.constants';
import type { ListProjectsDto } from './dto';
import type {
  Page,
  ProjectChanges,
  ProjectFields,
  ProjectsFacets,
  ProjectsSummary,
  ProjectView,
} from './projects.types';

/** Columna pública → columna SQL de los campos editables. */
const FIELD_COLUMNS: Record<keyof ProjectFields, string> = {
  code: 'code',
  name: 'name',
  client: 'client',
  owner: 'owner',
  ownerEmail: 'owner_email',
  status: 'status',
  progress: 'progress',
  startDate: 'start_date',
  endDate: 'end_date',
  description: 'description',
};

/**
 * Las fechas se formatean en SQL: el driver devolvería `Date` (medianoche local) y al
 * serializar a JSON el día cambiaría según la zona horaria.
 */
const VIEW_COLUMNS = `p.id, p.code, p.name, p.client, p.owner, p.owner_email AS "ownerEmail", p.status,
  COALESCE(p.progress, work.progress) AS progress, p.progress IS NOT NULL AS "progressManual",
  work.progress AS "progressAuto", work.done AS "workDone", work.total AS "workTotal",
  to_char(p.start_date, 'YYYY-MM-DD') AS "startDate",
  to_char(p.end_date, 'YYYY-MM-DD') AS "endDate",
  p.description, p.created_at AS "createdAt", p.updated_at AS "updatedAt",
  (SELECT count(*)::int FROM project_tasks t WHERE t.project_id = p.id) AS "tasksTotal"`;

/**
 * El proyecto con su avance calculado: trabajo completado sobre el total, redondeado hacia abajo para
 * que el 100 % sea solo cuando no falta nada. Sin trabajo, un proyecto completado está al 100 %.
 */
const VIEW_SOURCE = `projects p CROSS JOIN LATERAL (
    SELECT w.done, w.total,
           CASE WHEN w.total > 0 THEN 100 * w.done / w.total WHEN p.status = 'completed' THEN 100 ELSE 0 END AS progress
      FROM (SELECT count(*) FILTER (WHERE x.status = 'completed')::int AS done, count(*)::int AS total
              FROM (SELECT t.status FROM project_tasks t WHERE t.project_id = p.id
                    UNION ALL
                    SELECT a.status FROM assignments a
                     WHERE a.tenant_id = p.tenant_id AND a.project_id = p.id AND a.status <> 'cancelled') x) w
  ) work`;

/** Trabajo sin cerrar que ya pasó su fecha. Lo que está en espera no cuenta como vencido. */
const HAS_OVERDUE_WORK = `(
  EXISTS (SELECT 1 FROM project_tasks t
           WHERE t.project_id = p.id AND t.status <> 'completed' AND t.due_date < ${TODAY_SQL})
  OR EXISTS (SELECT 1 FROM assignments a
              WHERE a.tenant_id = p.tenant_id AND a.project_id = p.id
                AND a.status IN ('pending', 'in_progress') AND a.due_date < ${TODAY_SQL}))`;

type Db = DataSource | EntityManager;

/** Condición SQL: el proyecto `p` está entre los que alcanza quien consulta. */
const withinReach = (param: string) => `p.id = ANY(${param}::uuid[])`;

/**
 * Acceso a datos de proyectos. Solo SQL parametrizado; no contiene reglas de negocio.
 * Toda consulta filtra por `tenant_id` y excluye archivados.
 * `reach` limita además a los proyectos que alcanza quien consulta (`null` = todos).
 */
@Injectable()
export class ProjectsRepository {
  constructor(private readonly dataSource: DataSource) {}

  async list(tenantId: string, query: ListProjectsDto, reach: Reach): Promise<Page<ProjectView>> {
    const filters = new WhereBuilder();
    this.addFilters(filters, tenantId, query, reach);
    const [{ total }] = await this.dataSource.query(
      `SELECT count(*)::int AS total FROM projects p ${filters.sql}`,
      filters.params,
    );

    const where = new WhereBuilder();
    this.addFilters(where, tenantId, query, reach);
    const limit = where.push(query.limit);
    const offset = where.push(query.offset);
    const direction = query.sortDir === 'asc' ? 'ASC' : 'DESC';
    const items: ProjectView[] = await this.dataSource.query(
      `SELECT ${VIEW_COLUMNS}
         FROM ${VIEW_SOURCE}
         ${where.sql}
        ORDER BY ${PROJECT_SORT_COLUMNS[query.sortBy]} ${direction}, p.id ${direction}
        LIMIT ${limit} OFFSET ${offset}`,
      where.params,
    );
    return { items, total, limit: query.limit, offset: query.offset };
  }

  async findById(tenantId: string, id: string, db: Db = this.dataSource): Promise<ProjectView | null> {
    const [project] = await db.query(
      `SELECT ${VIEW_COLUMNS}
         FROM ${VIEW_SOURCE}
        WHERE p.id = $1 AND p.tenant_id = $2 AND p.archived_at IS NULL`,
      [id, tenantId],
    );
    return project ?? null;
  }

  /** Igual que `findById` pero bloquea la fila hasta el fin de la transacción. */
  async lockById(tx: EntityManager, tenantId: string, id: string): Promise<ProjectView | null> {
    const [project] = await tx.query(
      `SELECT ${VIEW_COLUMNS}
         FROM ${VIEW_SOURCE}
        WHERE p.id = $1 AND p.tenant_id = $2 AND p.archived_at IS NULL
        FOR UPDATE OF p`,
      [id, tenantId],
    );
    return project ?? null;
  }

  async insert(tx: EntityManager, tenantId: string, fields: ProjectFields): Promise<string> {
    const [row] = await tx.query(
      `INSERT INTO projects
         (tenant_id, code, name, client, owner, owner_email, status, progress, start_date, end_date, description)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)
       RETURNING id`,
      [
        tenantId,
        fields.code,
        fields.name,
        fields.client,
        fields.owner,
        fields.ownerEmail,
        fields.status,
        fields.progress,
        fields.startDate,
        fields.endDate,
        fields.description,
      ],
    );
    return row.id as string;
  }

  async addMember(tx: EntityManager, tenantId: string, id: string, userId: string): Promise<void> {
    await tx.query(
      `INSERT INTO project_members (project_id, user_id, tenant_id) VALUES ($1, $2, $3) ON CONFLICT DO NOTHING`,
      [id, userId, tenantId],
    );
  }

  async update(tx: EntityManager, tenantId: string, id: string, changes: ProjectChanges): Promise<void> {
    const assignments: string[] = [];
    const values: unknown[] = [];
    for (const key of Object.keys(changes) as (keyof ProjectFields)[]) {
      values.push(changes[key]!.to);
      assignments.push(`${FIELD_COLUMNS[key]} = $${values.length}`);
    }
    if (!assignments.length) return;

    values.push(id, tenantId);
    await tx.query(
      `UPDATE projects SET ${assignments.join(', ')}, updated_at = now()
        WHERE id = $${values.length - 1} AND tenant_id = $${values.length}`,
      values,
    );
  }

  async archive(tx: EntityManager, tenantId: string, id: string): Promise<Date> {
    // En UPDATE ... RETURNING el driver devuelve `[filas, cantidad]` (en INSERT, solo las filas).
    const [rows]: [{ archivedAt: Date }[], number] = await tx.query(
      `UPDATE projects SET archived_at = now(), updated_at = now()
        WHERE id = $1 AND tenant_id = $2 AND archived_at IS NULL
        RETURNING archived_at AS "archivedAt"`,
      [id, tenantId],
    );
    return rows[0].archivedAt;
  }

  async summary(tenantId: string, reach: Reach): Promise<ProjectsSummary> {
    const rows: { status: ProjectStatus; count: number; overdue: number }[] = await this.dataSource.query(
      `SELECT status, count(*)::int AS count,
              count(*) FILTER (WHERE status IN ('not_started', 'in_progress') AND ${HAS_OVERDUE_WORK})::int AS overdue
         FROM projects p
        WHERE tenant_id = $1 AND archived_at IS NULL
          AND ($2::uuid[] IS NULL OR ${withinReach('$2')})
        GROUP BY status`,
      [tenantId, reach],
    );
    const byStatus = Object.fromEntries(PROJECT_STATUSES.map((s) => [s, 0])) as ProjectsSummary['byStatus'];
    for (const row of rows) byStatus[row.status] = row.count;

    const total = Object.values(byStatus).reduce((sum, n) => sum + n, 0);
    const completed = byStatus.completed;
    return {
      total,
      completed,
      completedPercentage: total ? Math.round((completed / total) * 100) : 0,
      attention: rows.reduce((sum, row) => sum + row.overdue, 0),
      byStatus,
    };
  }

  async facets(tenantId: string, reach: Reach): Promise<ProjectsFacets> {
    const [clients, owners]: { value: string }[][] = await Promise.all(
      (['client', 'owner'] as const).map((column) =>
        this.dataSource.query(
          `SELECT DISTINCT ${column} AS value
             FROM projects p
            WHERE tenant_id = $1 AND archived_at IS NULL
              AND ($2::uuid[] IS NULL OR ${withinReach('$2')})
            ORDER BY ${column}`,
          [tenantId, reach],
        ),
      ),
    );
    return { clients: clients.map((r) => r.value), owners: owners.map((r) => r.value) };
  }

  async countActive(tx: EntityManager, tenantId: string): Promise<number> {
    const [{ total }] = await tx.query(
      `SELECT count(*)::int AS total FROM projects WHERE tenant_id = $1 AND archived_at IS NULL`,
      [tenantId],
    );
    return total as number;
  }

  /** Bloquea el tenant (serializa altas concurrentes) y devuelve su estado y el límite de su plan. */
  async lockTenantWithPlanLimit(
    tx: EntityManager,
    tenantId: string,
  ): Promise<{ status: string; maxProjects: number } | null> {
    const [tenant] = await tx.query(
      `SELECT t.status, p.max_projects AS "maxProjects"
         FROM tenants t JOIN plans p ON p.id = t.plan_id
        WHERE t.id = $1
        FOR UPDATE OF t`,
      [tenantId],
    );
    return tenant ?? null;
  }

  private addFilters(where: WhereBuilder, tenantId: string, query: ListProjectsDto, reach: Reach): void {
    where.add((p) => `(p.tenant_id = ${p} AND p.archived_at IS NULL)`, tenantId);
    if (reach) where.add(withinReach, reach);
    if (query.status) where.add((p) => `p.status = ${p}`, query.status);
    if (query.client?.trim()) where.add((p) => `lower(p.client) = lower(${p})`, query.client.trim());
    if (query.owner?.trim()) where.add((p) => `lower(p.owner) = lower(${p})`, query.owner.trim());
    if (query.search?.trim()) {
      const pattern = `%${escapeLike(query.search.trim())}%`;
      where.add(
        (p) => `(p.code ILIKE ${p} ESCAPE '\\'
                 OR p.name ILIKE ${p} ESCAPE '\\'
                 OR p.client ILIKE ${p} ESCAPE '\\')`,
        pattern,
      );
    }
  }
}
