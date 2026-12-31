import { BadRequestException, ConflictException, Injectable, Logger, NotFoundException, type OnApplicationBootstrap } from '@nestjs/common';
import { Cron, CronExpression } from '@nestjs/schedule';
import { DataSource, EntityManager } from 'typeorm';
import type { AuthUser } from '../../common/auth/auth-user';
import { tenantOf } from '../../common/auth/tenant-of';
import { AccessService } from '../access-control/access.service';
import { AuditService } from '../audit/audit.service';
import { canExecuteSql } from './assignable';
import { AssignmentsService, type AssignmentView } from './assignments.service';
import type { RecurrentTaskDto } from './dto';
import { TIME_ZONE, TODAY_SQL, today } from './today';

export interface RecurrentTaskView {
  id: string;
  projectId: string;
  projectName: string;
  areaId: string | null;
  areaName: string | null;
  assigneeId: string;
  assigneeName: string;
  title: string;
  description: string | null;
  estimatedMinutes: number;
  frequency: string;
  daysOfWeek: number[];
  dayOfMonth: number | null;
  isActive: boolean;
  /** Falso si el responsable dejó de estar activo o el proyecto no tiene ubicación. */
  configured: boolean;
  todayAssignment: { id: string; code: string } | null;
}

/** Puede generar: responsable activo y proyecto vigente con ubicación. */
const READY = `
  p.archived_at IS NULL AND p.latitude IS NOT NULL AND EXISTS (
    SELECT 1 FROM tenant_users tu
      JOIN users m ON m.id = tu.user_id AND m.status = 'active'
     WHERE tu.tenant_id = r.tenant_id AND tu.user_id = r.assignee_id AND tu.status = 'active'
       AND ${canExecuteSql('tu')})`;

const SELECT = `
  SELECT r.id, r.project_id AS "projectId", p.name AS "projectName", r.area_id AS "areaId", a.name AS "areaName",
         r.assignee_id AS "assigneeId", trim(concat(u.first_name, ' ', u.last_name)) AS "assigneeName",
         r.title, r.description, r.estimated_minutes AS "estimatedMinutes", r.frequency,
         r.days_of_week::int[] AS "daysOfWeek", r.day_of_month::int AS "dayOfMonth", r.is_active AS "isActive",
         (${READY}) AS configured,
         (SELECT json_build_object('id', g.id, 'code', 'A-' || to_char(g.number, 'FM999999000'))
            FROM assignments g
           WHERE g.recurrent_task_id = r.id AND g.occurrence_date = ${TODAY_SQL}) AS "todayAssignment"
    FROM recurrent_tasks r
    JOIN projects p ON p.id = r.project_id AND p.archived_at IS NULL
    JOIN users u ON u.id = r.assignee_id
    LEFT JOIN areas a ON a.id = r.area_id
   WHERE r.tenant_id = $1 AND ($2::uuid[] IS NULL OR r.project_id = ANY($2))`;

/** Programaciones que generan una asignación el día que les corresponde. */
@Injectable()
export class RecurrentTasksService implements OnApplicationBootstrap {
  private readonly logger = new Logger(RecurrentTasksService.name);

  constructor(
    private readonly dataSource: DataSource,
    private readonly assignments: AssignmentsService,
    private readonly audit: AuditService,
    private readonly access: AccessService,
  ) {}

  async list(user: AuthUser): Promise<RecurrentTaskView[]> {
    return this.dataSource.query(`${SELECT} ORDER BY r.created_at DESC LIMIT 200`, [
      tenantOf(user),
      await this.access.reach(user, 'assignments:create'),
    ]);
  }

  async get(user: AuthUser, id: string): Promise<RecurrentTaskView> {
    const [row] = await this.dataSource.query(`${SELECT} AND r.id = $3`, [
      tenantOf(user),
      await this.access.reach(user, 'assignments:create'),
      id,
    ]);
    if (!row) throw new NotFoundException('Tarea programada no encontrada');
    return row;
  }

  async create(user: AuthUser, dto: RecurrentTaskDto, ip: string | null): Promise<RecurrentTaskView> {
    await this.validate(user, dto);
    const id = await this.dataSource.transaction(async (tx) => {
      const [row] = await tx.query(
        `INSERT INTO recurrent_tasks
           (project_id, area_id, assignee_id, title, description, estimated_minutes, frequency, days_of_week,
            day_of_month, is_active, tenant_id, created_by)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12) RETURNING id`,
        [...values(dto), tenantOf(user), user.userId],
      );
      await this.log(tx, 'recurrent_task.created', user, row.id, ip);
      return row.id as string;
    });
    return this.get(user, id);
  }

  async update(user: AuthUser, id: string, dto: RecurrentTaskDto, ip: string | null): Promise<RecurrentTaskView> {
    await this.get(user, id);
    await this.validate(user, dto);
    await this.dataSource.transaction(async (tx) => {
      await tx.query(
        `UPDATE recurrent_tasks
            SET project_id = $1, area_id = $2, assignee_id = $3, title = $4, description = $5,
                estimated_minutes = $6, frequency = $7, days_of_week = $8, day_of_month = $9, is_active = $10,
                updated_at = now()
          WHERE id = $11`,
        [...values(dto), id],
      );
      await this.log(tx, 'recurrent_task.updated', user, id, ip);
    });
    return this.get(user, id);
  }

  async setActive(user: AuthUser, id: string, isActive: boolean, ip: string | null): Promise<RecurrentTaskView> {
    await this.get(user, id);
    await this.dataSource.transaction(async (tx) => {
      await tx.query(`UPDATE recurrent_tasks SET is_active = $2, updated_at = now() WHERE id = $1`, [id, isActive]);
      await this.log(tx, isActive ? 'recurrent_task.activated' : 'recurrent_task.paused', user, id, ip);
    });
    return this.get(user, id);
  }

  /** La copia nace pausada para que no genere hasta revisarla. */
  async duplicate(user: AuthUser, id: string, ip: string | null): Promise<RecurrentTaskView> {
    await this.get(user, id);
    const copyId = await this.dataSource.transaction(async (tx) => {
      const [row] = await tx.query(
        `INSERT INTO recurrent_tasks
           (tenant_id, project_id, area_id, assignee_id, created_by, title, description, estimated_minutes,
            frequency, days_of_week, day_of_month, is_active)
         SELECT tenant_id, project_id, area_id, assignee_id, $2, left(title, 172) || ' (Copia)', description,
                estimated_minutes, frequency, days_of_week, day_of_month, false
           FROM recurrent_tasks WHERE id = $1
         RETURNING id`,
        [id, user.userId],
      );
      await this.log(tx, 'recurrent_task.created', user, row.id, ip);
      return row.id as string;
    });
    return this.get(user, copyId);
  }

  /** Las asignaciones ya generadas se conservan. */
  async remove(user: AuthUser, id: string, ip: string | null): Promise<void> {
    await this.get(user, id);
    await this.dataSource.transaction(async (tx) => {
      await tx.query(`DELETE FROM recurrent_tasks WHERE id = $1`, [id]);
      await this.log(tx, 'recurrent_task.deleted', user, id, ip);
    });
  }

  /** Genera la de hoy a pedido; si ya existe, la devuelve. */
  async generateNow(user: AuthUser, id: string): Promise<AssignmentView> {
    const task = await this.get(user, id);
    if (!task.configured) throw new ConflictException('Completa la configuración antes de generar la asignación');
    if (!task.isActive) throw new ConflictException('Activa la tarea programada antes de generar la asignación');
    const assignmentId = await this.generate(tenantOf(user), id, user.userId);
    return this.assignments.get(user, assignmentId);
  }

  /** Al arrancar se pone al día: si estuvo apagado en el cambio de hora, no espera al siguiente. */
  async onApplicationBootstrap(): Promise<void> {
    try {
      await this.generateDue();
    } catch (error) {
      // No debe impedir que la API arranque; se reintenta cada hora.
      this.logger.error('No se revisaron las tareas programadas al arrancar', error instanceof Error ? error.stack : error);
    }
  }

  /** Cada hora crea lo que toca hoy y aún no existe; repetirlo no duplica. */
  @Cron(CronExpression.EVERY_HOUR, { timeZone: TIME_ZONE })
  async generateDue(): Promise<number> {
    const due: { id: string; tenantId: string }[] = await this.dataSource.query(
      `SELECT r.id, r.tenant_id AS "tenantId"
         FROM recurrent_tasks r
         JOIN projects p ON p.id = r.project_id
         JOIN tenants t ON t.id = r.tenant_id AND t.status = 'active'
        WHERE r.is_active AND (${READY})
          AND CASE WHEN r.frequency = 'monthly' THEN r.day_of_month = extract(day FROM ${TODAY_SQL})
                   ELSE extract(dow FROM ${TODAY_SQL})::int = ANY(r.days_of_week) END
          AND NOT EXISTS (SELECT 1 FROM assignments g
                           WHERE g.recurrent_task_id = r.id AND g.occurrence_date = ${TODAY_SQL})`,
    );
    let generated = 0;
    for (const { id, tenantId } of due) {
      try {
        await this.generate(tenantId, id, null);
        generated++;
      } catch (error) {
        // Una que falle no debe detener las demás.
        this.logger.error(`No se generó la tarea programada ${id}`, error instanceof Error ? error.stack : error);
      }
    }
    if (generated) this.logger.log(`${generated} asignación(es) recurrentes generadas`);
    return generated;
  }

  private async generate(tenantId: string, id: string, actorId: string | null): Promise<string> {
    const result = await this.dataSource.transaction(async (tx) => {
      // Mismo bloqueo que el alta manual: serializa la numeración y evita duplicados.
      await tx.query(`SELECT 1 FROM tenants WHERE id = $1 FOR UPDATE`, [tenantId]);
      const date = today();
      const [existing] = await tx.query(
        `SELECT id FROM assignments WHERE recurrent_task_id = $1 AND occurrence_date = $2`,
        [id, date],
      );
      if (existing) return { id: existing.id as string, created: false };

      const [task] = await tx.query(`SELECT * FROM recurrent_tasks WHERE id = $1 AND tenant_id = $2`, [id, tenantId]);
      if (!task) throw new NotFoundException('Tarea programada no encontrada');
      const assignmentId = await this.assignments.insert(tx, {
        tenantId,
        createdBy: task.created_by,
        projectId: task.project_id,
        areaId: task.area_id,
        assigneeId: task.assignee_id,
        title: task.title,
        description: task.description,
        priority: 'Media',
        startDate: date,
        dueDate: date,
        estimatedMinutes: task.estimated_minutes,
        recurrentTaskId: id,
        tasks: [task.title],
      });
      await this.audit.log(
        { action: 'assignment.created', actorId, tenantId, entityType: 'assignment', entityId: assignmentId,
          metadata: { recurrentTaskId: id } },
        tx,
      );
      return { id: assignmentId, created: true };
    });

    if (result.created) {
      const [created] = await this.dataSource.query(
        `SELECT a.id, a.assignee_id AS "assigneeId", 'A-' || to_char(a.number, 'FM999999000') AS code, a.title,
                p.name AS "projectName"
           FROM assignments a JOIN projects p ON p.id = a.project_id WHERE a.id = $1`,
        [result.id],
      );
      this.assignments.announceNew(tenantId, created);
    }
    return result.id;
  }

  private async validate(user: AuthUser, dto: RecurrentTaskDto): Promise<void> {
    const tenantId = tenantOf(user);
    if (!(await this.assignments.assignees(tenantId, dto.assigneeId)).length) {
      throw new BadRequestException('Elige un usuario activo de la empresa');
    }
    const [project] = await this.dataSource.query(
      `SELECT latitude FROM projects WHERE id = $1 AND tenant_id = $2 AND archived_at IS NULL`,
      [dto.projectId, tenantId],
    );
    if (!project) throw new BadRequestException('El proyecto no existe');
    await this.access.assertCanOn(user, 'assignments:create', dto.projectId);
    if (project.latitude === null) {
      throw new BadRequestException('Define la ubicación del proyecto antes de programar trabajo');
    }
    if (dto.areaId) {
      const [area] = await this.dataSource.query(`SELECT 1 FROM areas WHERE id = $1 AND project_id = $2`, [
        dto.areaId,
        dto.projectId,
      ]);
      if (!area) throw new BadRequestException('El área no existe en este proyecto');
    }
    if (dto.frequency === 'monthly' ? !dto.dayOfMonth : !dto.daysOfWeek?.length) {
      throw new BadRequestException('Elige cuándo se repite la tarea');
    }
  }

  private log(tx: EntityManager, action: string, user: AuthUser, id: string, ip: string | null) {
    return this.audit.log(
      { action, actorId: user.userId, tenantId: tenantOf(user), entityType: 'recurrent_task', entityId: id, ip },
      tx,
    );
  }
}

/** Columnas editables, en el orden que usan el alta y la edición. */
function values(dto: RecurrentTaskDto) {
  const monthly = dto.frequency === 'monthly';
  return [dto.projectId, dto.areaId ?? null, dto.assigneeId, dto.title, dto.description?.trim() || null,
    dto.estimatedMinutes, dto.frequency, monthly ? [] : dto.daysOfWeek, monthly ? dto.dayOfMonth : null, dto.isActive];
}
