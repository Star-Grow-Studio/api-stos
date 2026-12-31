import { BadRequestException, ConflictException, Injectable, Logger } from '@nestjs/common';
import { Cron, CronExpression } from '@nestjs/schedule';
import { DataSource } from 'typeorm';
import type { AuthUser } from '../../common/auth/auth-user';
import { tenantOf } from '../../common/auth/tenant-of';
import { AuditService } from '../audit/audit.service';
import { AssignmentEvents } from './assignment-events.service';
import { AssignmentsService, type AssignmentView } from './assignments.service';
import type { NonComplianceDto, ReopenDto } from './dto';
import { PushService } from './push.service';
import { TIME_ZONE, TODAY_SQL, today } from './today';
import { RequestLink } from '../requests/request-link.service';

interface Overdue {
  assignmentId: string;
  tenantId: string;
  assigneeId: string;
  createdBy: string;
  number: number;
  title: string;
}

/** Incumplimientos y reapertura. Reabrir conserva fotos, tareas, novedades e incumplimientos. */
@Injectable()
export class NonComplianceService {
  private readonly logger = new Logger(NonComplianceService.name);

  constructor(
    private readonly dataSource: DataSource,
    private readonly assignments: AssignmentsService,
    private readonly audit: AuditService,
    private readonly events: AssignmentEvents,
    private readonly push: PushService,
    private readonly requestLink: RequestLink,
  ) {}

  async history(user: AuthUser, id: string) {
    await this.assignments.get(user, id);
    const [nonCompliances, reopenings, changes] = await Promise.all([
      this.dataSource.query(
        `SELECT n.id, n.title, n.description, n.type, n.severity, n.corrective_action AS "correctiveAction",
                to_char(n.due_date, 'YYYY-MM-DD') AS "dueDate", n.detected_at AS "detectedAt",
                n.resolved_at AS "resolvedAt",
                nullif(trim(concat(u.first_name, ' ', u.last_name)), '') AS "reportedByName"
           FROM assignment_non_compliances n
           LEFT JOIN users u ON u.id = n.reported_by
          WHERE n.assignment_id = $1
          ORDER BY n.detected_at DESC`,
        [id],
      ),
      this.dataSource.query(
        `SELECT r.id, r.reason, to_char(r.new_due_date, 'YYYY-MM-DD') AS "newDueDate", r.created_at AS "createdAt",
                r.previous_completed_at AS "previousCompletedAt",
                trim(concat(u.first_name, ' ', u.last_name)) AS "reopenedByName"
           FROM assignment_reopenings r
           JOIN users u ON u.id = r.reopened_by
          WHERE r.assignment_id = $1
          ORDER BY r.created_at DESC`,
        [id],
      ),
      this.dataSource.query(
        `SELECT l.id, l.action, l.metadata, l.created_at AS "createdAt",
                trim(concat(u.first_name, ' ', u.last_name)) AS "actorName"
           FROM audit_log l
           JOIN users u ON u.id = l.actor_id
          WHERE l.entity_type = 'assignment' AND l.entity_id = $1
            AND l.action IN ('assignment.edited', 'assignment.reassigned', 'assignment.cancelled',
                             'assignment.task_added', 'assignment.task_removed',
                             'assignment.stand_by', 'assignment.resumed')
          ORDER BY l.created_at DESC`,
        [id],
      ),
    ]);
    return { nonCompliances, reopenings, changes };
  }

  async register(user: AuthUser, id: string, dto: NonComplianceDto, ip: string | null) {
    const assignment = await this.assignments.allowed(user, id, 'assignments:reopen');
    if (assignment.status === 'cancelled') throw new ConflictException('La asignación está cancelada');
    await this.dataSource.transaction(async (tx) => {
      await tx.query(
        `INSERT INTO assignment_non_compliances
           (assignment_id, title, description, type, severity, corrective_action, due_date, reported_by)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
        [id, dto.title, dto.description, dto.type, dto.severity, dto.correctiveAction?.trim() || null,
         dto.dueDate ?? null, user.userId],
      );
      // Una asignación viva pasa a espera: queda pausada hasta que se reanude.
      const [paused] = await tx.query(
        `UPDATE assignments SET status = 'stand_by', updated_at = now()
          WHERE id = $1 AND status IN ('pending', 'in_progress')
          RETURNING id`,
        [id],
      );
      if (paused) await this.audit.log(this.entry('assignment.stand_by', user, id, ip), tx);
      await this.audit.log(this.entry('assignment.non_compliance', user, id, ip), tx);
    });
    this.announce(user, assignment, `Incumplimiento en ${assignment.code}`, dto.title);
    return this.history(user, id);
  }

  /**
   * Sale de la espera: recupera el punto previo del ciclo (sin cambiar la fecha
   * límite) y cierra los incumplimientos abiertos, que dan paso a la subsanación.
   */
  async resume(user: AuthUser, id: string, ip: string | null): Promise<AssignmentView> {
    const assignment = await this.assignments.allowed(user, id, 'assignments:reopen');
    if (assignment.status !== 'stand_by') throw new ConflictException('La asignación no está en espera');
    await this.dataSource.transaction(async (tx) => {
      await tx.query(
        `UPDATE assignments
            SET status = CASE WHEN started_at IS NULL THEN 'pending' ELSE 'in_progress' END,
                updated_at = now()
          WHERE id = $1`,
        [id],
      );
      await tx.query(
        `UPDATE assignment_non_compliances SET resolved_at = now() WHERE assignment_id = $1 AND resolved_at IS NULL`,
        [id],
      );
      await this.audit.log(this.entry('assignment.resumed', user, id, ip), tx);
    });
    this.announce(user, assignment, `${assignment.code} reanudada`, 'La asignación volvió a estar activa.');
    return this.assignments.get(user, id);
  }

  /** Quien revisa evidencias también la reabre, al pedir correcciones. */
  async reopen(
    user: AuthUser,
    id: string,
    dto: ReopenDto,
    ip: string | null,
    permission: 'assignments:reopen' | 'evidence:review' = 'assignments:reopen',
  ): Promise<AssignmentView> {
    const assignment = await this.assignments.allowed(user, id, permission);
    if (dto.dueDate < today()) throw new BadRequestException('La nueva fecha límite no puede estar en el pasado');
    const reopenable =
      assignment.status === 'completed' ||
      assignment.status === 'cancelled' ||
      assignment.overdue ||
      assignment.hasNonCompliance;
    if (!reopenable) {
      throw new ConflictException('Solo se reabren asignaciones vencidas, cerradas o con incumplimiento');
    }

    const request = await this.dataSource.transaction(async (tx) => {
      await tx.query(
        `INSERT INTO assignment_reopenings
           (assignment_id, reason, previous_due_date, new_due_date, previous_completed_at, reopened_by)
         SELECT id, $2, due_date, $3, completed_at, $4 FROM assignments WHERE id = $1`,
        [id, dto.reason, dto.dueDate, user.userId],
      );
      await tx.query(
        `UPDATE assignments
            SET status = 'in_progress', due_date = $2, estimated_minutes = coalesce($3, estimated_minutes),
                started_at = coalesce(started_at, now()), completed_at = NULL, updated_at = now()
          WHERE id = $1`,
        [id, dto.dueDate, dto.estimatedMinutes ?? null],
      );
      // Con la nueva fecha, lo anterior deja de estar activo; queda en el historial.
      await tx.query(
        `UPDATE assignment_non_compliances SET resolved_at = now() WHERE assignment_id = $1 AND resolved_at IS NULL`,
        [id],
      );
      await this.audit.log(this.entry('assignment.reopened', user, id, ip), tx);
      return this.requestLink.reopen(tx, id, user.userId);
    });
    this.requestLink.publish(request);
    this.announce(user, assignment, `${assignment.code} reabierta`, dto.reason);
    return this.assignments.get(user, id);
  }

  /**
   * Registra como incumplimiento lo que no se completó dentro de su fecha límite (el día límite
   * todavía cuenta). La restricción única evita repetirlo, también con varias instancias.
   */
  @Cron(CronExpression.EVERY_HOUR, { timeZone: TIME_ZONE })
  async flagOverdue(): Promise<number> {
    const flagged: Overdue[] = await this.dataSource.query(
      `WITH inserted AS (
         INSERT INTO assignment_non_compliances
           (assignment_id, title, description, type, severity, missed_due_date)
         SELECT a.id, 'Plazo vencido',
                'No se completó antes de la fecha límite (' || to_char(a.due_date, 'YYYY-MM-DD') || ').',
                'plazo', 'alta', a.due_date
           FROM assignments a
           JOIN projects p ON p.id = a.project_id AND p.archived_at IS NULL
          WHERE a.status IN ('pending', 'in_progress') AND a.due_date < ${TODAY_SQL}
         ON CONFLICT ON CONSTRAINT uq_non_compliance_missed DO NOTHING
         RETURNING assignment_id
       )
       SELECT a.id AS "assignmentId", a.tenant_id AS "tenantId", a.assignee_id AS "assigneeId",
              a.created_by AS "createdBy", a.number, a.title
         FROM inserted i JOIN assignments a ON a.id = i.assignment_id`,
    );
    for (const a of flagged) {
      this.events.publish({ ...a, type: 'updated' });
      const message = {
        category: 'alerts' as const,
        title: `Incumplimiento en A-${String(a.number).padStart(3, '0')}`,
        body: `Plazo vencido: ${a.title}`,
        url: `/app/assignments/${a.assignmentId}`,
      };
      for (const userId of new Set([a.assigneeId, a.createdBy])) void this.push.send(userId, a.tenantId, message);
    }
    if (flagged.length) this.logger.log(`${flagged.length} asignación(es) marcadas por plazo vencido`);
    return flagged.length;
  }

  /** Avisa una vez cuando pasa la fecha de subsanación sin haberse resuelto. */
  @Cron(CronExpression.EVERY_HOUR, { timeZone: TIME_ZONE })
  async remindCorrectiveOverdue(): Promise<number> {
    const overdue: (Overdue & { reportedBy: string | null })[] = await this.dataSource.query(
      `WITH reminded AS (
         UPDATE assignment_non_compliances n SET reminded_at = now()
           FROM assignments a JOIN projects p ON p.id = a.project_id AND p.archived_at IS NULL
          WHERE a.id = n.assignment_id AND n.resolved_at IS NULL AND n.reminded_at IS NULL
            AND n.due_date < ${TODAY_SQL}
         RETURNING n.assignment_id, n.reported_by
       )
       SELECT a.id AS "assignmentId", a.tenant_id AS "tenantId", a.assignee_id AS "assigneeId",
              a.created_by AS "createdBy", a.number, a.title, r.reported_by AS "reportedBy"
         FROM reminded r JOIN assignments a ON a.id = r.assignment_id`,
    );
    for (const a of overdue) {
      const message = {
        category: 'alerts' as const,
        title: `Subsanación vencida en A-${String(a.number).padStart(3, '0')}`,
        body: a.title,
        url: `/app/assignments/${a.assignmentId}`,
      };
      for (const userId of new Set([a.assigneeId, a.reportedBy ?? a.createdBy])) {
        void this.push.send(userId, a.tenantId, message);
      }
    }
    return overdue.length;
  }

  private announce(user: AuthUser, a: AssignmentView, title: string, body: string) {
    this.events.publish({ tenantId: tenantOf(user), assigneeId: a.assigneeId, assignmentId: a.id, type: 'updated' });
    if (a.assigneeId !== user.userId) {
      void this.push.send(a.assigneeId, tenantOf(user), {
        category: 'alerts',
        title,
        body: body.slice(0, 120),
        url: `/app/assignments/${a.id}`,
      });
    }
  }

  private entry(action: string, user: AuthUser, id: string, ip: string | null) {
    return { action, actorId: user.userId, tenantId: tenantOf(user), entityType: 'assignment', entityId: id, ip };
  }
}
