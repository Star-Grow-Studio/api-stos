import { visibleReportsSql } from '../access-control/groups.sql';
import { gives, reachOf, type Reach } from '../access-control/project-reach';
import { TAKEN_AT } from '../files/files.types';
import { BadRequestException, Injectable } from '@nestjs/common';
import { DataSource } from 'typeorm';

import type { AuthUser } from '../../common/auth/auth-user';
import { tenantOf } from '../../common/auth/tenant-of';
import { AccessService } from '../access-control/access.service';
import { today, TIME_ZONE, TODAY_SQL } from '../assignments/today';
import type { DashboardQueryDto } from './dto';
import { canExecuteSql } from '../assignments/assignable';

/** Fecha local de un instante, para comparar con los días que elige el usuario. */
const localDay = (column: string) => `(${column} AT TIME ZONE '${TIME_ZONE}')::date`;

const addDays = (day: string, days: number) =>
  new Date(Date.parse(`${day}T00:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10);

/** Qué alcanza cada quien: `null` significa «no le corresponde ver eso». */
interface Scope {
  tenantId: string;
  userId: string;
  /** `tenant`: las del equipo en los proyectos que alcanza; `own`: solo las propias. */
  assignments: 'tenant' | 'own' | null;
  assignmentReach: Reach;
  projects: boolean;
  projectReach: Reach;
  requests: boolean;
  requestReach: Reach;
  collaborators: boolean;
  evidenceReview: boolean;
  reports: boolean;
  exportReach: Reach;
  reportReach: Reach;
}

/** Indicadores del panel, recortados a lo que el rol y sus permisos dejan ver. */
@Injectable()
export class DashboardService {
  constructor(
    private readonly dataSource: DataSource,
    private readonly access: AccessService,
  ) {}

  async overview(user: AuthUser, query: DashboardQueryDto) {
    const to = query.to ?? today();
    const from = query.from ?? addDays(to, -7);
    if (from > to) throw new BadRequestException('El periodo está invertido');
    const scope = await this.scope(user);

    const [summary, productivity, compliance, projectActivity, assignments, activity, options] = await Promise.all([
      this.summary(scope, query, from, to),
      this.productivity(scope, query, from, to),
      this.compliance(scope, query, from, to),
      this.projectActivity(scope, query, from, to),
      this.recentAssignments(scope, query),
      this.activity(scope, query, from, to),
      this.options(scope),
    ]);

    return {
      scope: scope.assignments ?? 'none',
      period: { from, to },
      summary,
      analytics: {
        productivity,
        compliance,
        projectActivity,
        recentAssignments: assignments,
        recentNotifications: activity,
      },
      options,
      updatedAt: new Date().toISOString(),
    };
  }

  private async scope(user: AuthUser): Promise<Scope> {
    const tenantId = tenantOf(user);
    const permissions = (await this.access.getAccess(user))?.permissions ?? [];
    const can = (code: string) => permissions.includes(code);
    const grants = await this.access.grants(user);
    const reach = (code: string) => reachOf(grants, (g) => gives(g, code));
    return {
      tenantId,
      userId: user.userId,
      assignments: can('assignments:read') ? (can('assignments:read-all') ? 'tenant' : 'own') : null,
      assignmentReach: reach('assignments:read-all'),
      // Quien ejecuta labores no tiene el portafolio en su menú: tampoco en su panel.
      projects: can('projects:read') && (can('projects:read-all') || can('projects:portfolio')),
      projectReach: await this.access.visibleProjects(user),
      requests: can('requests:manage'),
      requestReach: reach('requests:manage'),
      collaborators: can('employees:read'),
      evidenceReview: can('evidence:review'),
      reports: can('reports:read'),
      exportReach: reach('reports:export'),
      reportReach: reach('reports:read'),
    };
  }

  /** `WHERE` de asignaciones con el alcance y los filtros. Siempre sobre el alias `a`. */
  private assignmentWhere(scope: Scope, query: DashboardQueryDto) {
    const params: unknown[] = [scope.tenantId];
    const add = (value: unknown) => `$${params.push(value)}`;
    let sql = `a.tenant_id = $1 AND p.archived_at IS NULL`;
    if (scope.assignmentReach) {
      sql += ` AND (a.project_id = ANY(${add(scope.assignmentReach)}::uuid[]) OR a.assignee_id = ${add(scope.userId)})`;
    }
    if (scope.assignments === 'tenant' && query.employeeIds?.length) sql += ` AND a.assignee_id = ANY(${add(query.employeeIds)}::uuid[])`;
    if (query.projectIds?.length) sql += ` AND a.project_id = ANY(${add(query.projectIds)}::uuid[])`;
    if (query.projectStatuses?.length) sql += ` AND p.status = ANY(${add(query.projectStatuses)}::text[])`;
    if (query.activities?.length) sql += ` AND a.title = ANY(${add(query.activities)}::text[])`;
    if (query.assignmentStatuses?.length) sql += ` AND a.status = ANY(${add(query.assignmentStatuses)}::text[])`;
    const fromSql = `FROM assignments a JOIN projects p ON p.id = a.project_id`;
    return { params, add, fromSql, where: sql };
  }

  private projectWhere(scope: Scope, query: DashboardQueryDto) {
    const params: unknown[] = [scope.tenantId];
    const add = (value: unknown) => `$${params.push(value)}`;
    let where = `p.tenant_id = $1 AND p.archived_at IS NULL`;
    if (scope.projectReach) where += ` AND p.id = ANY(${add(scope.projectReach)}::uuid[])`;
    if (query.projectIds?.length) where += ` AND p.id = ANY(${add(query.projectIds)}::uuid[])`;
    if (query.projectStatuses?.length) where += ` AND p.status = ANY(${add(query.projectStatuses)}::text[])`;
    return { params, where };
  }

  /** Lo que no corresponde al rol viaja como `null` y la pantalla no lo pinta. */
  private async summary(scope: Scope, query: DashboardQueryDto, from: string, to: string) {
    const summary = {
      activeProjects: null as number | null,
      completedProjects: null as number | null,
      pendingAssignments: null as number | null,
      runningAssignments: null as number | null,
      completedAssignments: null as number | null,
      overdueAssignments: null as number | null,
      /** De las vencidas, las que nadie ha iniciado. */
      overduePending: null as number | null,
      standByAssignments: null as number | null,
      activeCollaborators: null as number | null,
      pendingEvidence: null as number | null,
      openRequests: null as number | null,
      readyReports: null as number | null,
    };

    if (scope.projects) {
      const { params, where } = this.projectWhere(scope, query);
      const [row] = await this.dataSource.query(
        `SELECT count(*) FILTER (WHERE p.status = 'in_progress')::int AS active,
                count(*) FILTER (WHERE p.status = 'completed')::int AS completed
           FROM projects p WHERE ${where}`,
        params,
      );
      summary.activeProjects = row.active;
      summary.completedProjects = row.completed;
    }

    if (scope.assignments) {
      const { params, add, fromSql, where } = this.assignmentWhere(scope, query);
      const [row] = await this.dataSource.query(
        `SELECT count(*) FILTER (WHERE a.status = 'pending')::int AS pending,
                count(*) FILTER (WHERE a.status = 'in_progress')::int AS running,
                count(*) FILTER (WHERE a.status = 'completed'
                  AND ${localDay('a.completed_at')} BETWEEN ${add(from)} AND ${add(to)})::int AS completed,
                count(*) FILTER (WHERE a.status IN ('pending', 'in_progress') AND a.due_date < ${TODAY_SQL})::int AS overdue,
                count(*) FILTER (WHERE a.status = 'pending' AND a.due_date < ${TODAY_SQL})::int AS "overduePending",
                count(*) FILTER (WHERE a.status = 'stand_by')::int AS "standBy",
                count(*) FILTER (WHERE a.status <> 'cancelled'
                  AND EXISTS (SELECT 1 FROM files f WHERE f.entity_type = 'assignment' AND f.entity_id = a.id
                                 AND f.collection = 'evidences'
                                 AND NOT EXISTS (SELECT 1 FROM evidence_reviews r
                                                  WHERE r.assignment_id = a.id AND r.reviewed_at >= f.created_at)))::int
                  AS "toReview"
           ${fromSql} WHERE ${where}`,
        params,
      );
      summary.pendingAssignments = row.pending;
      summary.runningAssignments = row.running;
      summary.completedAssignments = row.completed;
      summary.overdueAssignments = row.overdue;
      summary.overduePending = row.overduePending;
      summary.standByAssignments = row.standBy;
      if (scope.evidenceReview) summary.pendingEvidence = row.toReview;
    }

    if (scope.collaborators) {
      const [row] = await this.dataSource.query(
        `SELECT count(*)::int AS n FROM tenant_users tu
           JOIN users u ON u.id = tu.user_id AND u.status = 'active'
          WHERE tu.tenant_id = $1 AND tu.status = 'active'`,
        [scope.tenantId],
      );
      summary.activeCollaborators = row.n;
    }

    if (scope.requests) {
      const [row] = await this.dataSource.query(
        `SELECT count(*)::int AS n FROM requests
          WHERE tenant_id = $1 AND status NOT IN ('RESOLVED', 'CLOSED', 'REJECTED')
            AND ($2::uuid[] IS NULL OR project_id = ANY($2)) AND ($3::uuid[] IS NULL OR project_id = ANY($3))`,
        [scope.tenantId, query.projectIds?.length ? query.projectIds : null, scope.requestReach],
      );
      summary.openRequests = row.n;
    }

    if (scope.reports) {
      const [row] = await this.dataSource.query(
        `SELECT count(*)::int AS n FROM reports r
          WHERE r.tenant_id = $1 AND r.status = 'ready' AND ${visibleReportsSql('$2', '$3')}`,
        [scope.tenantId, scope.exportReach, scope.reportReach],
      );
      summary.readyReports = row.n;
    }

    return summary;
  }

  /** Asignaciones completadas por día, semana o mes según lo largo del periodo. */
  private async productivity(scope: Scope, query: DashboardQueryDto, from: string, to: string) {
    if (!scope.assignments) return null;
    const days = (Date.parse(to) - Date.parse(from)) / 86_400_000 + 1;
    const unit = days <= 14 ? 'day' : days <= 92 ? 'week' : 'month';
    const { params, add, fromSql, where } = this.assignmentWhere(scope, query);
    const start = add(from);
    const end = add(to);
    const points: { day: string; value: number }[] = await this.dataSource.query(
      `WITH done AS (
         SELECT date_trunc('${unit}', ${localDay('a.completed_at')}::timestamp) AS bucket, count(*)::int AS n
           ${fromSql}
          WHERE ${where} AND a.status = 'completed' AND ${localDay('a.completed_at')} BETWEEN ${start} AND ${end}
          GROUP BY 1)
       SELECT to_char(s.bucket, 'YYYY-MM-DD') AS day, COALESCE(done.n, 0) AS value
         FROM generate_series(date_trunc('${unit}', ${start}::date::timestamp), ${end}::date::timestamp,
                              '1 ${unit}'::interval) AS s(bucket)
         LEFT JOIN done ON done.bucket = s.bucket
        ORDER BY s.bucket`,
      params,
    );
    const format = new Intl.DateTimeFormat('es-CO', {
      timeZone: 'UTC',
      ...(unit === 'month' ? { month: 'short' } : days <= 8 ? { weekday: 'short' } : { day: 'numeric', month: 'short' }),
    });
    return {
      points: points.map(({ day, value }) => ({
        label: format.format(new Date(`${day}T00:00:00Z`)).replace(/\./g, '').replace(' de ', ' '),
        value,
      })),
    };
  }

  /**
   * Cumplimiento de lo que vencía en el periodo: a tiempo, con retraso,
   * vencido sin cerrar o todavía en plazo. Cambia día a día con el trabajo, a
   * diferencia del estado del portafolio. `rate` es el porcentaje a tiempo
   * sobre lo que ya debía estar cerrado (`null` si aún no vence nada).
   */
  private async compliance(scope: Scope, query: DashboardQueryDto, from: string, to: string) {
    if (!scope.assignments) return null;
    const { params, add, fromSql, where } = this.assignmentWhere(scope, query);
    const start = add(from);
    const end = add(to);
    const done = localDay('a.completed_at');
    const [row]: { onTime: number; late: number; overdue: number; onTrack: number }[] =
      await this.dataSource.query(
        `SELECT count(*) FILTER (WHERE a.status = 'completed' AND ${done} <= a.due_date)::int AS "onTime",
                count(*) FILTER (WHERE a.status = 'completed' AND ${done} > a.due_date)::int AS late,
                count(*) FILTER (WHERE a.status IN ('pending', 'in_progress', 'stand_by')
                                   AND a.due_date < ${TODAY_SQL})::int AS overdue,
                count(*) FILTER (WHERE a.status IN ('pending', 'in_progress', 'stand_by')
                                   AND a.due_date >= ${TODAY_SQL})::int AS "onTrack"
           ${fromSql}
          WHERE ${where} AND a.status <> 'cancelled' AND a.due_date BETWEEN ${start} AND ${end}`,
        params,
      );
    const settled = row.onTime + row.late + row.overdue;
    return {
      ...row,
      total: settled + row.onTrack,
      rate: settled ? Math.round((100 * row.onTime) / settled) : null,
    };
  }

  /**
   * Los proyectos con más movimiento en el periodo (asignaciones que vencían,
   * cerradas, creadas y fotos subidas), con su avance sobre lo que vencía y lo
   * que quedó vencido. Solo para quien ve el portafolio.
   */
  private async projectActivity(scope: Scope, query: DashboardQueryDto, from: string, to: string) {
    if (!scope.projects) return null;
    const { params, add, fromSql, where } = this.assignmentWhere(scope, query);
    let scoped = where;
    if (scope.projectReach) scoped += ` AND p.id = ANY(${add(scope.projectReach)}::uuid[])`;
    const start = add(from);
    const end = add(to);
    const inPeriod = (column: string) => `${localDay(column)} BETWEEN ${start} AND ${end}`;
    const rows: {
      id: string;
      name: string;
      code: string;
      due: number;
      done: number;
      overdue: number;
      evidences: number;
    }[] = await this.dataSource.query(
      `WITH scoped AS (
         SELECT a.id, a.project_id, a.status, a.due_date, a.completed_at, a.created_at
           ${fromSql} WHERE ${scoped} AND a.status <> 'cancelled'),
       photos AS (
         SELECT s.project_id, count(*)::int AS n
           FROM files f JOIN scoped s ON f.entity_type = 'assignment' AND f.entity_id = s.id
          WHERE f.tenant_id = $1 AND ${inPeriod(TAKEN_AT)}
          GROUP BY 1),
       totals AS (
         SELECT project_id,
                count(*) FILTER (WHERE due_date BETWEEN ${start} AND ${end})::int AS due,
                count(*) FILTER (WHERE due_date BETWEEN ${start} AND ${end} AND status = 'completed')::int AS done,
                count(*) FILTER (WHERE due_date BETWEEN ${start} AND ${end} AND due_date < ${TODAY_SQL}
                                   AND status IN ('pending', 'in_progress', 'stand_by'))::int AS overdue,
                count(*) FILTER (WHERE status = 'completed' AND ${inPeriod('completed_at')})::int AS closed,
                count(*) FILTER (WHERE ${inPeriod('created_at')})::int AS created
           FROM scoped GROUP BY 1)
       SELECT p.id, p.name, p.code, t.due, t.done, t.overdue, COALESCE(ph.n, 0) AS evidences
         FROM totals t
         JOIN projects p ON p.id = t.project_id
         LEFT JOIN photos ph ON ph.project_id = t.project_id
        WHERE t.due + t.closed + t.created + COALESCE(ph.n, 0) > 0
        ORDER BY t.due + t.closed + t.created + COALESCE(ph.n, 0) DESC, p.name
        LIMIT 5`,
      params,
    );
    return rows.map((row) => ({
      ...row,
      progress: row.due ? Math.round((100 * row.done) / row.due) : null,
    }));
  }

  private recentAssignments(scope: Scope, query: DashboardQueryDto) {
    if (!scope.assignments) return Promise.resolve(null);
    const { params, fromSql, where } = this.assignmentWhere(scope, query);
    return this.dataSource.query(
      `SELECT a.id, 'A-' || to_char(a.number, 'FM999999000') AS code, p.name AS "projectName", p.code AS "projectCode",
              a.title AS activity, a.status, a.priority, to_char(a.due_date, 'YYYY-MM-DD') AS "dueDate",
              a.status IN ('pending', 'in_progress') AND a.due_date < ${TODAY_SQL} AS overdue,
              trim(concat(u.first_name, ' ', u.last_name)) AS employee,
              CASE WHEN a.status = 'completed' THEN 100 ELSE COALESCE((
                SELECT round(100.0 * count(t.completed_at) / NULLIF(count(*), 0))::int
                  FROM assignment_tasks t WHERE t.assignment_id = a.id), 0) END AS progress
         ${fromSql} JOIN users u ON u.id = a.assignee_id
        WHERE ${where} ORDER BY a.updated_at DESC LIMIT 5`,
      params,
    );
  }

  /** Lo último que pasó en lo que cada quien puede ver. */
  private async activity(scope: Scope, query: DashboardQueryDto, from: string, to: string) {
    const events: Promise<Event[]>[] = [];
    const period = (column: string, add: (v: unknown) => string) =>
      `${localDay(column)} BETWEEN ${add(from)} AND ${add(to)}`;
    const person = `trim(concat(u.first_name, ' ', u.last_name))`;

    if (scope.assignments) {
      const sources = [
        { kind: 'completed', at: 'a.completed_at', join: '', extra: `a.status = 'completed'` },
        { kind: 'created', at: 'a.created_at', join: '', extra: `a.status <> 'cancelled'` },
        {
          kind: 'nonCompliance',
          at: 'n.detected_at',
          join: 'JOIN assignment_non_compliances n ON n.assignment_id = a.id',
          extra: 'true',
        },
      ];
      for (const source of sources) {
        const { params, add, fromSql, where } = this.assignmentWhere(scope, query);
        events.push(
          this.dataSource.query(
            `SELECT '${source.kind}' AS kind, a.id::text AS ref, ${source.at} AS "occurredAt",
                    concat(${person}, ' · ', p.name) AS detail
               ${fromSql} ${source.join} JOIN users u ON u.id = a.assignee_id
              WHERE ${where} AND ${source.extra} AND ${period(source.at, add)}
              ORDER BY ${source.at} DESC LIMIT 5`,
            params,
          ),
        );
      }
    }

    if (scope.requests) {
      const params: unknown[] = [scope.tenantId, query.projectIds?.length ? query.projectIds : null, scope.requestReach];
      const add = (value: unknown) => `$${params.push(value)}`;
      events.push(
        this.dataSource.query(
          `SELECT 'request' AS kind, r.id::text AS ref, r.created_at AS "occurredAt",
                  concat(r.requester_name, ' · ', p.name) AS detail
             FROM requests r JOIN projects p ON p.id = r.project_id
            WHERE r.tenant_id = $1 AND ($2::uuid[] IS NULL OR r.project_id = ANY($2))
              AND ($3::uuid[] IS NULL OR r.project_id = ANY($3)) AND ${period('r.created_at', add)}
            ORDER BY r.created_at DESC LIMIT 5`,
          params,
        ),
      );
    }

    if (scope.reports) {
      const params: unknown[] = [scope.tenantId, scope.exportReach, scope.reportReach];
      const add = (value: unknown) => `$${params.push(value)}`;
      events.push(
        this.dataSource.query(
          `SELECT 'report' AS kind, r.id::text AS ref, r.created_at AS "occurredAt", r.title AS detail
             FROM reports r
            WHERE r.tenant_id = $1 AND r.status = 'ready' AND ${period('r.created_at', add)}
              AND ${visibleReportsSql('$2', '$3')}
            ORDER BY r.created_at DESC LIMIT 5`,
          params,
        ),
      );
    }

    return (await Promise.all(events))
      .flat()
      .sort((a, b) => b.occurredAt.getTime() - a.occurredAt.getTime())
      .slice(0, 5)
      .map((e) => ({ id: `${e.kind}-${e.ref}`, ...EVENT_LOOK[e.kind], detail: e.detail, occurredAt: e.occurredAt }));
  }

  /** Lo que se puede elegir en los filtros, dentro del mismo alcance. */
  private async options(scope: Scope) {
    const all: DashboardQueryDto = {};
    const { params, fromSql, where } = this.assignmentWhere(scope, all);
    const projects = this.projectWhere(scope, all);
    const [projectRows, employees, activities] = await Promise.all([
      scope.projects
        ? this.dataSource.query(`SELECT p.id, p.name AS label FROM projects p WHERE ${projects.where} ORDER BY p.name`, projects.params)
        : [],
      scope.assignments === 'tenant'
        ? this.dataSource.query(
            `SELECT u.id, trim(concat(u.first_name, ' ', u.last_name)) AS label FROM tenant_users tu
               JOIN users u ON u.id = tu.user_id AND u.status = 'active'
              WHERE tu.tenant_id = $1 AND tu.status = 'active' AND ${canExecuteSql('tu')} ORDER BY label`,
            [scope.tenantId],
          )
        : [],
      scope.assignments
        ? this.dataSource.query(`SELECT DISTINCT a.title AS id, a.title AS label ${fromSql} WHERE ${where} ORDER BY 1 LIMIT 50`, params)
        : [],
    ]);
    return { projects: projectRows, employees, activities };
  }
}

type EventKind = 'completed' | 'created' | 'nonCompliance' | 'request' | 'report';

interface Event {
  kind: EventKind;
  ref: string;
  occurredAt: Date;
  detail: string;
}

const EVENT_LOOK: Record<EventKind, { title: string; tone: string; icon: string }> = {
  completed: { title: 'Asignación completada', tone: 'success', icon: 'check-circle' },
  created: { title: 'Nueva asignación', tone: 'info', icon: 'clipboard' },
  nonCompliance: { title: 'Incumplimiento registrado', tone: 'danger', icon: 'alert' },
  request: { title: 'Novedad recibida', tone: 'warning', icon: 'bell' },
  report: { title: 'Informe listo', tone: 'info', icon: 'chart' },
};
