import { BadRequestException, ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { DataSource, EntityManager } from 'typeorm';
import type { AuthUser } from '../../common/auth/auth-user';
import { tenantOf } from '../../common/auth/tenant-of';
import { AuditService } from '../audit/audit.service';
import { AssignmentEvents } from './assignment-events.service';
import { AssignmentsService, type AssignmentView } from './assignments.service';
import type { UpdateAssignmentDto } from './dto';
import { PushService } from './push.service';
import { today } from './today';

const MAX_TASKS = 30;

/**
 * Cambios del asignador sobre una asignación abierta: editar, reasignar, tareas y cancelar.
 * Proyecto y área no se cambian porque las fotos se validan contra ellos.
 */
@Injectable()
export class AssignmentManagementService {
  constructor(
    private readonly dataSource: DataSource,
    private readonly assignments: AssignmentsService,
    private readonly audit: AuditService,
    private readonly events: AssignmentEvents,
    private readonly push: PushService,
  ) {}

  async update(user: AuthUser, id: string, dto: UpdateAssignmentDto, ip: string | null): Promise<AssignmentView> {
    const before = await this.assignments.allowed(user, id, 'assignments:edit');
    // También sin cambios: una cerrada no se edita.
    await this.whileOpen(id, async () => undefined);
    const reassigned = dto.assigneeId !== before.assigneeId;
    const [assignee] = reassigned ? await this.assignments.assignees(tenantOf(user), dto.assigneeId) : [];
    if (reassigned && !assignee) throw new BadRequestException('Elige un usuario activo de la empresa');
    if (dto.dueDate !== before.dueDate && dto.dueDate < today()) {
      throw new BadRequestException('La nueva fecha límite no puede estar en el pasado');
    }
    if (dto.startDate && dto.startDate > dto.dueDate) {
      throw new BadRequestException('La fecha límite no puede ser anterior a la de inicio');
    }

    const next = {
      title: dto.title,
      description: dto.description?.trim() || null,
      priority: dto.priority,
      startDate: dto.startDate ?? null,
      dueDate: dto.dueDate,
      estimatedMinutes: dto.estimatedMinutes ?? null,
    };
    const labels: Record<keyof typeof next, string> = {
      title: 'título',
      description: 'descripción',
      priority: 'prioridad',
      startDate: 'fecha programada',
      dueDate: 'fecha límite',
      estimatedMinutes: 'tiempo estimado',
    };
    const fields = (Object.keys(next) as (keyof typeof next)[])
      .filter((key) => next[key] !== before[key])
      .map((key) => labels[key]);
    if (!reassigned && !fields.length) return before;

    await this.whileOpen(id, async (tx) => {
      await tx.query(
        `UPDATE assignments
            SET title = $2, description = $3, priority = $4, start_date = $5, due_date = $6,
                estimated_minutes = $7, assignee_id = $8, updated_at = now()
          WHERE id = $1`,
        [id, next.title, next.description, next.priority, next.startDate, next.dueDate,
         next.estimatedMinutes, dto.assigneeId],
      );
      if (fields.length) await this.log(tx, 'assignment.edited', user, id, ip, { fields });
      if (reassigned) {
        // El nuevo responsable debe tomarla; las tareas hechas y las fotos se conservan.
        // En espera se conserva: reasignar no resume la pausa por sí solo.
        await tx.query(
          `UPDATE assignments
              SET status = CASE WHEN status = 'stand_by' THEN 'stand_by' ELSE 'pending' END,
                  started_at = NULL
            WHERE id = $1`,
          [id],
        );
        await this.log(tx, 'assignment.reassigned', user, id, ip, { from: before.assigneeName, to: assignee.name });
      }
    });

    const after = await this.assignments.get(user, id);
    this.publish(user, after);
    if (reassigned) {
      // El anterior también debe enterarse: desaparece de su lista.
      this.publish(user, before);
      this.notify(before.assigneeId, user, `${before.code} reasignada`, 'Ya no está a tu cargo', '/app/assignments');
      this.notify(after.assigneeId, user, `Nueva asignación ${after.code}`, `${after.title} · ${after.projectName}`,
        `/app/assignments/${id}`);
    } else {
      this.notify(after.assigneeId, user, `${after.code} actualizada`, `Cambió: ${fields.join(', ')}`,
        `/app/assignments/${id}`);
    }
    return after;
  }

  async cancel(user: AuthUser, id: string, reason: string, ip: string | null): Promise<AssignmentView> {
    const assignment = await this.assignments.allowed(user, id, 'assignments:cancel');
    await this.whileOpen(id, async (tx) => {
      await tx.query(`UPDATE assignments SET status = 'cancelled', updated_at = now() WHERE id = $1`, [id]);
      await tx.query(
        `UPDATE assignment_non_compliances SET resolved_at = now() WHERE assignment_id = $1 AND resolved_at IS NULL`,
        [id],
      );
      await this.log(tx, 'assignment.cancelled', user, id, ip, { reason });
    });
    this.publish(user, assignment);
    this.notify(assignment.assigneeId, user, `${assignment.code} cancelada`, reason, `/app/assignments/${id}`);
    return this.assignments.get(user, id);
  }

  async addTask(user: AuthUser, id: string, title: string, ip: string | null): Promise<AssignmentView> {
    const assignment = await this.assignments.allowed(user, id, 'assignments:edit');
    await this.whileOpen(id, async (tx) => {
      const [{ total, position }] = await tx.query(
        `SELECT count(*)::int AS total, coalesce(max(position), -1) + 1 AS position
           FROM assignment_tasks WHERE assignment_id = $1`,
        [id],
      );
      if (total >= MAX_TASKS) throw new ConflictException(`Máximo ${MAX_TASKS} tareas por asignación`);
      await tx.query(`INSERT INTO assignment_tasks (assignment_id, title, position) VALUES ($1, $2, $3)`, [
        id,
        title,
        position,
      ]);
      await this.log(tx, 'assignment.task_added', user, id, ip, { title });
    });
    this.publish(user, assignment);
    return this.assignments.get(user, id);
  }

  async removeTask(user: AuthUser, id: string, taskId: string, ip: string | null): Promise<AssignmentView> {
    const assignment = await this.assignments.allowed(user, id, 'assignments:edit');
    await this.whileOpen(id, async (tx) => {
      const tasks: { id: string; title: string }[] = await tx.query(
        `SELECT id, title FROM assignment_tasks WHERE assignment_id = $1`,
        [id],
      );
      const task = tasks.find((t) => t.id === taskId);
      if (!task) throw new NotFoundException('Tarea no encontrada');
      if (tasks.length === 1) throw new ConflictException('La asignación necesita al menos una tarea');
      await tx.query(`DELETE FROM assignment_tasks WHERE id = $1`, [taskId]);
      await this.log(tx, 'assignment.task_removed', user, id, ip, { title: task.title });
    });
    this.publish(user, assignment);
    return this.assignments.get(user, id);
  }

  /** Bloquea la fila para que no se cierre mientras se modifica. */
  private async whileOpen(id: string, work: (tx: EntityManager) => Promise<void>): Promise<void> {
    await this.dataSource.transaction(async (tx) => {
      const [row] = await tx.query(`SELECT status FROM assignments WHERE id = $1 FOR UPDATE`, [id]);
      // En espera sigue abierta: se puede editar y reasignar sin salir de la pausa.
      if (row.status !== 'pending' && row.status !== 'in_progress' && row.status !== 'stand_by') {
        throw new ConflictException('La asignación está cerrada; reábrela para modificarla');
      }
      await work(tx);
    });
  }

  private publish(user: AuthUser, a: AssignmentView) {
    this.events.publish({ tenantId: tenantOf(user), assigneeId: a.assigneeId, assignmentId: a.id, type: 'updated' });
  }

  private notify(userId: string, actor: AuthUser, title: string, body: string, url: string) {
    if (userId !== actor.userId) {
      void this.push.send(userId, tenantOf(actor), { category: 'assignments', title, body: body.slice(0, 120), url });
    }
  }

  private log(
    tx: EntityManager,
    action: string,
    user: AuthUser,
    id: string,
    ip: string | null,
    metadata: Record<string, unknown>,
  ) {
    return this.audit.log(
      { action, actorId: user.userId, tenantId: tenantOf(user), entityType: 'assignment', entityId: id, ip, metadata },
      tx,
    );
  }
}
