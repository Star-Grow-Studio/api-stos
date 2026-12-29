import { BadRequestException, ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { DataSource, EntityManager } from 'typeorm';
import type { AuthUser } from '../../common/auth/auth-user';
import { AuditService } from '../audit/audit.service';
import { InvitationsService } from '../members/invitations.service';
import type {
  CreateTaskDto,
  ImportWorkDto,
  InviteToTeamDto,
  TaskPriority,
  TaskStatus,
  TeamMemberDto,
  UpdateTaskDto,
} from './dto/project-work.dto';
import { ProjectsRepository } from './projects.repository';

export interface TeamMemberView {
  id: string;
  /** `null`: persona externa, sin cuenta. */
  userId: string | null;
  name: string;
  role: string;
  taskCount: number;
}

export interface ProjectTaskView {
  id: string;
  name: string;
  memberId: string | null;
  assignee: string | null;
  areaId: string | null;
  areaName: string | null;
  dueDate: string;
  status: TaskStatus;
  priority: TaskPriority;
  description: string | null;
  estimatedMinutes: number | null;
}

export type ActivityType = 'photo' | 'task_completed' | 'task_updated' | 'assignment';

export interface ProjectActivityView {
  id: string;
  type: ActivityType;
  title: string;
  detail: string;
  createdAt: Date;
}

/** Invitada por correo: no forma parte del equipo hasta que acepta. */
export interface TeamInvitationView {
  id: string;
  email: string;
  role: string;
  expiresAt: Date;
  expired: boolean;
}

export interface ProjectWorkView {
  team: TeamMemberView[];
  /** Vacío para quien solo puede consultar el proyecto: son correos de otras personas. */
  invitations: TeamInvitationView[];
  tasks: ProjectTaskView[];
  activities: ProjectActivityView[];
}

const STATUS_LABELS: Record<TaskStatus, string> = {
  pending: 'Pendiente',
  in_progress: 'En curso',
  completed: 'Completado',
};
const DEFAULT_ROLE = 'Colaborador de campo';
/** Permisos en la empresa de quien se invita desde un proyecto; el cargo del equipo no da permisos. */
const INVITED_ACCOUNT_ROLE = 'employee';
const RECENT_ACTIVITY = 20;
/** Las fotos se suben de una en una: las de una misma tanda cuentan como una sola actividad. */
const PHOTO_BATCH = '5 minutes';

/** El nombre de un usuario es siempre el de su cuenta. */
const MEMBER_NAME = `COALESCE(NULLIF(trim(concat(u.first_name, ' ', u.last_name)), ''), m.name)`;

/**
 * Equipo, actividades y actividad de un proyecto. La actividad la escribe el servidor con el usuario
 * de la sesión: nadie puede figurar como autor de algo que no hizo.
 */
@Injectable()
export class ProjectWorkService {
  constructor(
    private readonly dataSource: DataSource,
    private readonly projects: ProjectsRepository,
    private readonly audit: AuditService,
    private readonly invitations: InvitationsService,
  ) {}

  async get(tenantId: string, projectId: string, canManage: boolean): Promise<ProjectWorkView> {
    if (!(await this.projects.findById(tenantId, projectId))) {
      throw new NotFoundException('Proyecto no encontrado');
    }
    const work = await this.read(this.dataSource.manager, projectId);
    return canManage ? work : { ...work, invitations: [] };
  }

  /** Mismo correo de invitación que en Usuarios y permisos. Si ya tenía una pendiente, solo se le suma el proyecto. */
  async invite(tenantId: string, projectId: string, dto: InviteToTeamDto, actor: AuthUser, ip: string | null) {
    const [member] = await this.dataSource.query(
      `SELECT COALESCE(NULLIF(trim(concat(u.first_name, ' ', u.last_name)), ''), u.email) AS name, tu.status
         FROM tenant_users tu JOIN users u ON u.id = tu.user_id WHERE tu.tenant_id = $1 AND u.email = $2`,
      [tenantId, dto.email],
    );
    if (member) {
      throw new ConflictException({
        message:
          member.status === 'active'
            ? `${member.name} ya tiene cuenta en la empresa: búscala en la lista y asígnala`
            : `${member.name} ya tiene cuenta en la empresa, pero está inactiva: reactívala en Usuarios y permisos`,
        code: 'ALREADY_MEMBER',
      });
    }
    const project = { id: projectId, role: dto.role };
    const alreadyInvited = await this.invitations.addProjectToPending(tenantId, dto.email, project);
    const emailSent = alreadyInvited
      ? null
      : (await this.invitations.invite(tenantId, { email: dto.email, roleCode: INVITED_ACCOUNT_ROLE }, actor, ip, project))
          .emailSent;

    const work = await this.inProject(tenantId, projectId, async (tx) => {
      const who = await this.actorName(tx, actor);
      // Sin el correo: la actividad la ve cualquiera que consulte el proyecto.
      await this.record(tx, tenantId, projectId, actor, 'assignment', `${who} invitó a una persona al equipo`, dto.role);
      await this.log(tx, 'project.member_invited', tenantId, projectId, actor, ip, { email: dto.email, role: dto.role });
    });
    /** `null`: ya tenía un correo de invitación anterior y no se envió otro. */
    return { ...work, emailSent };
  }

  /** La saca del proyecto. Si la invitación solo existía por este proyecto, su enlace deja de servir. */
  removeInvitation(tenantId: string, projectId: string, invitationId: string, actor: AuthUser, ip: string | null) {
    return this.inProject(tenantId, projectId, async (tx) => {
      const [invitation] = await tx.query(
        `SELECT i.email, pi.from_project AS "fromProject"
           FROM project_invitations pi JOIN invitations i ON i.id = pi.invitation_id
          WHERE pi.invitation_id = $1 AND pi.project_id = $2 AND i.accepted_at IS NULL AND i.revoked_at IS NULL
          FOR UPDATE OF i`,
        [invitationId, projectId],
      );
      if (!invitation) throw new NotFoundException('Invitación no encontrada');
      await tx.query(`DELETE FROM project_invitations WHERE invitation_id = $1 AND project_id = $2`, [
        invitationId,
        projectId,
      ]);
      if (invitation.fromProject) {
        await tx.query(`UPDATE project_invitations SET from_project = true WHERE invitation_id = $1`, [invitationId]);
        await tx.query(
          `UPDATE invitations SET revoked_at = now()
            WHERE id = $1 AND NOT EXISTS (SELECT 1 FROM project_invitations WHERE invitation_id = $1)`,
          [invitationId],
        );
      }
      await this.log(tx, 'project.invitation_removed', tenantId, projectId, actor, ip, { email: invitation.email });
    });
  }

  /** Deja el equipo exactamente como se envía. */
  setTeam(tenantId: string, projectId: string, members: TeamMemberDto[], actor: AuthUser, ip: string | null) {
    return this.inProject(tenantId, projectId, async (tx) => {
      const before = await this.team(tx, projectId);
      const kept = new Set<string>();
      for (const dto of members) kept.add(await this.upsertMember(tx, tenantId, projectId, dto));
      await tx.query(
        `UPDATE project_team SET active = false WHERE project_id = $1 AND active AND NOT (id = ANY($2::uuid[]))`,
        [projectId, [...kept]],
      );
      // Quien sale del equipo pierde el acceso que le daba. Si tiene asignaciones, lo sigue viendo por ellas.
      await tx.query(
        `DELETE FROM project_members m USING project_team t
          WHERE t.project_id = $1 AND t.id = ANY($2::uuid[]) AND m.project_id = $1 AND m.user_id = t.user_id`,
        [projectId, before.filter((b) => !kept.has(b.id)).map((b) => b.id)],
      );

      const after = await this.team(tx, projectId);
      const added = after.filter((m) => !before.some((b) => b.id === m.id));
      const removed = before.filter((b) => !kept.has(b.id));
      const changed = after.filter((m) => before.some((b) => b.id === m.id && b.role !== m.role));
      if (!added.length && !removed.length && !changed.length) return;

      const who = await this.actorName(tx, actor);
      const record = (title: string, members: readonly TeamMemberView[]) =>
        this.record(tx, tenantId, projectId, actor, 'assignment', title, names(members));
      if (added.length) await record(`${who} incorporó ${people(added.length)} al equipo`, added);
      if (removed.length) await record(`${who} retiró ${people(removed.length)} del equipo`, removed);
      if (changed.length) await record(`${who} cambió el cargo de ${people(changed.length)}`, changed);
      await this.log(tx, 'project.team_updated', tenantId, projectId, actor, ip, {
        added: added.map((m) => m.name),
        removed: removed.map((m) => m.name),
        roles: changed.map((m) => ({ name: m.name, role: m.role })),
      });
    });
  }

  createTasks(tenantId: string, projectId: string, tasks: CreateTaskDto[], actor: AuthUser, ip: string | null) {
    return this.inProject(tenantId, projectId, async (tx) => {
      // La primera de la lista queda arriba: el listado va de la más reciente a la más antigua.
      for (const dto of [...tasks].reverse()) {
        const memberId = await this.resolveAssignee(tx, tenantId, projectId, dto);
        await this.assertArea(tx, projectId, dto.areaId);
        await tx.query(
          `INSERT INTO project_tasks (tenant_id, project_id, member_id, area_id, name, description, due_date, status,
                                      priority, estimated_minutes, created_by, created_at)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, clock_timestamp())`,
          [
            tenantId,
            projectId,
            memberId,
            dto.areaId ?? null,
            dto.name,
            dto.description || null,
            dto.dueDate,
            dto.status ?? 'pending',
            dto.priority ?? 'medium',
            dto.estimatedMinutes ?? null,
            actor.userId,
          ],
        );
      }
      const who = await this.actorName(tx, actor);
      await this.record(
        tx,
        tenantId,
        projectId,
        actor,
        'assignment',
        tasks.length === 1 ? `${who} creó una actividad` : `${who} creó ${tasks.length} actividades`,
        names(tasks.map((t) => ({ name: `«${t.name}»` }))),
      );
      await this.log(tx, 'project.tasks_created', tenantId, projectId, actor, ip, { tasks: tasks.map((t) => t.name) });
    });
  }

  updateTask(
    tenantId: string,
    projectId: string,
    taskId: string,
    dto: UpdateTaskDto,
    actor: AuthUser,
    ip: string | null,
  ) {
    return this.inProject(tenantId, projectId, async (tx) => {
      const current = await this.requireTask(tx, projectId, taskId);
      if (dto.areaId !== undefined && dto.areaId !== current.areaId) await this.assertArea(tx, projectId, dto.areaId);
      const next = {
        name: dto.name ?? current.name,
        memberId: await this.nextAssignee(tx, tenantId, projectId, dto, current.memberId),
        areaId: dto.areaId === undefined ? current.areaId : dto.areaId,
        dueDate: dto.dueDate ?? current.dueDate,
        status: dto.status ?? current.status,
        priority: dto.priority ?? current.priority,
        description: dto.description === undefined ? current.description : dto.description || null,
      };
      const changed = (Object.keys(next) as (keyof typeof next)[]).filter((key) => next[key] !== current[key]);
      if (!changed.length) return;

      await tx.query(
        `UPDATE project_tasks SET name = $2, member_id = $3, area_id = $4, due_date = $5, status = $6, priority = $7,
                description = $8, updated_at = now() WHERE id = $1`,
        [taskId, next.name, next.memberId, next.areaId, next.dueDate, next.status, next.priority, next.description],
      );
      const who = await this.actorName(tx, actor);
      if (changed.some((key) => key !== 'status')) {
        await this.record(tx, tenantId, projectId, actor, 'task_updated', `${who} editó una actividad`, `«${next.name}»`);
      }
      if (next.status !== current.status) {
        await this.record(
          tx,
          tenantId,
          projectId,
          actor,
          next.status === 'completed' ? 'task_completed' : 'task_updated',
          `${who} cambió el estado de «${next.name}»`,
          `${STATUS_LABELS[current.status]} → ${STATUS_LABELS[next.status]}`,
        );
      }
      await this.log(tx, 'project.task_updated', tenantId, projectId, actor, ip, {
        taskId,
        name: next.name,
        changes: Object.fromEntries(changed.map((key) => [key, { from: current[key], to: next[key] }])),
      });
    });
  }

  removeTask(tenantId: string, projectId: string, taskId: string, actor: AuthUser, ip: string | null) {
    return this.inProject(tenantId, projectId, async (tx) => {
      const task = await this.requireTask(tx, projectId, taskId);
      await tx.query(`DELETE FROM project_tasks WHERE id = $1`, [taskId]);
      const who = await this.actorName(tx, actor);
      await this.record(tx, tenantId, projectId, actor, 'task_updated', `${who} eliminó una actividad`, `«${task.name}»`);
      await this.log(tx, 'project.task_deleted', tenantId, projectId, actor, ip, { taskId, name: task.name });
    });
  }

  importWork(tenantId: string, projectId: string, dto: ImportWorkDto, actor: AuthUser, ip: string | null) {
    return this.inProject(tenantId, projectId, async (tx) => {
      const [{ used }] = await tx.query(
        `SELECT EXISTS (SELECT 1 FROM project_team WHERE project_id = $1)
             OR EXISTS (SELECT 1 FROM project_tasks WHERE project_id = $1)
             OR EXISTS (SELECT 1 FROM project_activity WHERE project_id = $1 AND type <> 'photo') AS used`,
        [projectId],
      );
      if (used || (!dto.members.length && !dto.tasks.length)) return;

      const byName = new Map<string, string>();
      for (const member of dto.members) {
        if (member.name) byName.set(member.name.toLowerCase(), await this.upsertMember(tx, tenantId, projectId, member));
      }
      for (const task of [...dto.tasks].reverse()) {
        const assignee = task.assignee?.toLowerCase();
        if (task.assignee && assignee && !byName.has(assignee)) {
          byName.set(
            assignee,
            await this.upsertMember(tx, tenantId, projectId, { name: task.assignee, role: DEFAULT_ROLE }),
          );
        }
        // Un área que ya no existe deja la actividad en el proyecto general.
        await tx.query(
          `INSERT INTO project_tasks (tenant_id, project_id, member_id, area_id, name, description, due_date, status,
                                      priority, created_by, created_at)
           VALUES ($1, $2, $3, (SELECT id FROM areas WHERE id = $4 AND project_id = $2), $5, $6, $7, $8, $9, $10,
                   clock_timestamp())`,
          [
            tenantId,
            projectId,
            (assignee && byName.get(assignee)) || null,
            task.areaId ?? null,
            task.name,
            task.description || null,
            task.dueDate,
            task.status,
            task.priority ?? 'medium',
            actor.userId,
          ],
        );
      }
      const who = await this.actorName(tx, actor);
      await this.record(
        tx,
        tenantId,
        projectId,
        actor,
        'assignment',
        `${who} trasladó el equipo y las actividades guardados en su navegador`,
        `${people(byName.size)} · ${dto.tasks.length === 1 ? '1 actividad' : `${dto.tasks.length} actividades`}`,
      );
      await this.log(tx, 'project.work_imported', tenantId, projectId, actor, ip, {
        members: byName.size,
        tasks: dto.tasks.length,
      });
    });
  }

  /** Suma las fotos a la última actividad si es del mismo usuario y de hace un momento. */
  recordPhotos(tenantId: string, projectId: string, count: number, actor: AuthUser): Promise<void> {
    return this.dataSource.transaction(async (tx) => {
      if (count < 1 || !(await this.projects.lockById(tx, tenantId, projectId))) return;
      const [last] = await tx.query(
        `SELECT id, type, actor_id AS "actorId", count, created_at > now() - interval '${PHOTO_BATCH}' AS recent
           FROM project_activity WHERE project_id = $1 ORDER BY created_at DESC LIMIT 1`,
        [projectId],
      );
      const who = await this.actorName(tx, actor);
      const title = (total: number) =>
        total === 1 ? `${who} subió una fotografía` : `${who} subió ${total} fotografías`;
      if (last?.recent && last.type === 'photo' && last.actorId === actor.userId) {
        const total = last.count + count;
        await tx.query(
          `UPDATE project_activity SET count = $2, title = left($3, 300), created_at = clock_timestamp() WHERE id = $1`,
          [last.id, total, title(total)],
        );
        return;
      }
      await this.record(tx, tenantId, projectId, actor, 'photo', title(count), '', count);
    });
  }

  // ── Interno ────────────────────────────────────────────────────────────────

  private async read(db: EntityManager, projectId: string): Promise<ProjectWorkView> {
    // En serie: dentro de una transacción solo hay una conexión.
    const team = await this.team(db, projectId);
    const tasks = await this.tasks(db, projectId);
    const activities: ProjectActivityView[] = await db.query(
      `SELECT id, type, title, detail, created_at AS "createdAt"
         FROM project_activity WHERE project_id = $1 ORDER BY created_at DESC LIMIT ${RECENT_ACTIVITY}`,
      [projectId],
    );
    const invitations: TeamInvitationView[] = await db.query(
      `SELECT i.id, i.email, pi.role, i.expires_at AS "expiresAt", i.expires_at <= now() AS expired
         FROM project_invitations pi JOIN invitations i ON i.id = pi.invitation_id
        WHERE pi.project_id = $1 AND i.accepted_at IS NULL AND i.revoked_at IS NULL ORDER BY pi.created_at, i.email`,
      [projectId],
    );
    return { team, invitations, tasks, activities };
  }

  private team(db: EntityManager, projectId: string): Promise<TeamMemberView[]> {
    return db.query(
      `SELECT m.id, m.user_id AS "userId", ${MEMBER_NAME} AS name, m.role,
              (SELECT count(*)::int FROM project_tasks t WHERE t.member_id = m.id) AS "taskCount"
         FROM project_team m LEFT JOIN users u ON u.id = m.user_id
        WHERE m.project_id = $1 AND m.active ORDER BY m.created_at, m.id`,
      [projectId],
    );
  }

  private tasks(db: EntityManager, projectId: string, taskId: string | null = null): Promise<ProjectTaskView[]> {
    return db.query(
      `SELECT t.id, t.name, t.member_id AS "memberId",
              CASE WHEN m.id IS NULL THEN NULL ELSE ${MEMBER_NAME} END AS assignee,
              t.area_id AS "areaId", NULLIF(concat_ws(' › ', parent.name, a.name), '') AS "areaName",
              to_char(t.due_date, 'YYYY-MM-DD') AS "dueDate", t.status, t.priority, t.description,
              t.estimated_minutes AS "estimatedMinutes"
         FROM project_tasks t
         LEFT JOIN project_team m ON m.id = t.member_id
         LEFT JOIN users u ON u.id = m.user_id
         LEFT JOIN areas a ON a.id = t.area_id
         LEFT JOIN areas parent ON parent.id = a.parent_id
        WHERE t.project_id = $1 AND ($2::uuid IS NULL OR t.id = $2)
        ORDER BY t.created_at DESC, t.id`,
      [projectId, taskId],
    );
  }

  private async requireTask(tx: EntityManager, projectId: string, taskId: string): Promise<ProjectTaskView> {
    const [task] = await this.tasks(tx, projectId, taskId);
    if (!task) throw new NotFoundException('Actividad no encontrada');
    return task;
  }

  private async assertArea(tx: EntityManager, projectId: string, areaId: string | null | undefined): Promise<void> {
    if (!areaId) return;
    const [area] = await tx.query(`SELECT 1 FROM areas WHERE id = $1 AND project_id = $2`, [areaId, projectId]);
    if (!area) throw new BadRequestException('El área no existe en este proyecto');
  }

  /** Quien ya era responsable puede seguir siéndolo aunque haya salido del equipo. */
  private async nextAssignee(
    tx: EntityManager,
    tenantId: string,
    projectId: string,
    dto: UpdateTaskDto,
    current: string | null,
  ): Promise<string | null> {
    if (dto.memberId === undefined && dto.userId === undefined) return current;
    if (dto.memberId && dto.memberId === current) return current;
    return this.resolveAssignee(tx, tenantId, projectId, dto);
  }

  private async resolveAssignee(
    tx: EntityManager,
    tenantId: string,
    projectId: string,
    dto: { memberId?: string | null; userId?: string | null },
  ): Promise<string | null> {
    if (dto.memberId) {
      const [member] = await tx.query(`SELECT id FROM project_team WHERE id = $1 AND project_id = $2 AND active`, [
        dto.memberId,
        projectId,
      ]);
      if (!member) throw new BadRequestException('El responsable no pertenece al equipo del proyecto');
      return member.id as string;
    }
    if (!dto.userId) return null;
    const [member] = await tx.query(`SELECT id FROM project_team WHERE user_id = $1 AND project_id = $2 AND active`, [
      dto.userId,
      projectId,
    ]);
    return member?.id ?? this.upsertMember(tx, tenantId, projectId, { userId: dto.userId, role: DEFAULT_ROLE });
  }

  /** Quien ya estuvo en el equipo se reactiva, con sus actividades. */
  private async upsertMember(
    tx: EntityManager,
    tenantId: string,
    projectId: string,
    dto: TeamMemberDto,
  ): Promise<string> {
    if (dto.id) {
      const [found] = await tx.query(`SELECT id FROM project_team WHERE id = $1 AND project_id = $2`, [
        dto.id,
        projectId,
      ]);
      if (!found) throw new BadRequestException('Alguno de los integrantes no pertenece a este proyecto');
      await tx.query(`UPDATE project_team SET role = $2, active = true WHERE id = $1`, [dto.id, dto.role]);
      return dto.id;
    }
    if (dto.userId) {
      const [row] = await tx.query(
        `INSERT INTO project_team (tenant_id, project_id, user_id, name, role, created_at)
         SELECT $1::uuid, $2::uuid, u.id,
                left(COALESCE(NULLIF(trim(concat(u.first_name, ' ', u.last_name)), ''), u.email), 160), $4,
                clock_timestamp()
           FROM tenant_users tu JOIN users u ON u.id = tu.user_id
          WHERE tu.tenant_id = $1::uuid AND tu.user_id = $3 AND tu.status = 'active'
         ON CONFLICT (project_id, user_id) WHERE user_id IS NOT NULL
         DO UPDATE SET role = EXCLUDED.role, active = true
         RETURNING id`,
        [tenantId, projectId, dto.userId, dto.role],
      );
      if (!row) throw new BadRequestException('Alguna de las personas no está activa en esta empresa');
      return row.id as string;
    }
    if (!dto.name) throw new BadRequestException('Indica el nombre de cada integrante');
    const [existing] = await tx.query(
      `SELECT m.id FROM project_team m LEFT JOIN users u ON u.id = m.user_id
        WHERE m.project_id = $1 AND lower(${MEMBER_NAME}) = lower($2) ORDER BY m.active DESC LIMIT 1`,
      [projectId, dto.name],
    );
    if (existing) return this.upsertMember(tx, tenantId, projectId, { id: existing.id, role: dto.role });
    // Escrito a mano, pero con cuenta en la empresa: se vincula a su usuario.
    const accounts = await tx.query(
      `SELECT u.id FROM tenant_users tu JOIN users u ON u.id = tu.user_id
        WHERE tu.tenant_id = $1 AND tu.status = 'active'
          AND lower(trim(concat(u.first_name, ' ', u.last_name))) = lower($2) LIMIT 2`,
      [tenantId, dto.name],
    );
    if (accounts.length === 1) {
      return this.upsertMember(tx, tenantId, projectId, { userId: accounts[0].id, role: dto.role });
    }
    const [row] = await tx.query(
      `INSERT INTO project_team (tenant_id, project_id, name, role, created_at)
       VALUES ($1, $2, $3, $4, clock_timestamp()) RETURNING id`,
      [tenantId, projectId, dto.name, dto.role],
    );
    return row.id as string;
  }

  private inProject(
    tenantId: string,
    projectId: string,
    work: (tx: EntityManager) => Promise<void>,
  ): Promise<ProjectWorkView> {
    return this.dataSource.transaction(async (tx) => {
      if (!(await this.projects.lockById(tx, tenantId, projectId))) {
        throw new NotFoundException('Proyecto no encontrado');
      }
      await work(tx);
      // Quien está en el equipo puede ver el proyecto, haya entrado desde el equipo o por una actividad.
      await tx.query(
        `INSERT INTO project_members (project_id, user_id, tenant_id)
         SELECT project_id, user_id, tenant_id FROM project_team
          WHERE project_id = $1 AND active AND user_id IS NOT NULL
         ON CONFLICT (project_id, user_id) DO NOTHING`,
        [projectId],
      );
      return this.read(tx, projectId);
    });
  }

  private async actorName(tx: EntityManager, actor: AuthUser): Promise<string> {
    const [user] = await tx.query(
      `SELECT COALESCE(NULLIF(trim(concat(first_name, ' ', last_name)), ''), email) AS name FROM users WHERE id = $1`,
      [actor.userId],
    );
    return (user?.name as string | undefined) ?? 'Un usuario';
  }

  private async record(
    tx: EntityManager,
    tenantId: string,
    projectId: string,
    actor: AuthUser,
    type: ActivityType,
    title: string,
    detail: string,
    count = 1,
  ): Promise<void> {
    await tx.query(
      `INSERT INTO project_activity (tenant_id, project_id, actor_id, type, title, detail, count)
       VALUES ($1, $2, $3, $4, left($5, 300), left($6, 500), $7)`,
      [tenantId, projectId, actor.userId, type, title, detail, count],
    );
  }

  private log(
    tx: EntityManager,
    action: string,
    tenantId: string,
    projectId: string,
    actor: AuthUser,
    ip: string | null,
    metadata: Record<string, unknown>,
  ) {
    return this.audit.log(
      { action, actorId: actor.userId, tenantId, entityType: 'project', entityId: projectId, ip, metadata },
      tx,
    );
  }
}

const people = (count: number) => (count === 1 ? '1 integrante' : `${count} integrantes`);

/** «Ana, Luis y 3 más»: cuenta sobre la misma lista que nombra. */
function names(items: readonly { name: string }[]): string {
  const shown = items
    .slice(0, 2)
    .map((i) => i.name)
    .join(', ');
  return items.length > 2 ? `${shown} y ${items.length - 2} más` : shown;
}
