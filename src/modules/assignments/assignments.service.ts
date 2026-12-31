import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { concatMap, mergeMap, type Observable } from 'rxjs';
import { DataSource, EntityManager } from 'typeorm';
import type { AuthUser } from '../../common/auth/auth-user';
import { tenantOf } from '../../common/auth/tenant-of';
import { AccessService } from '../access-control/access.service';
import type { PermissionCode } from '../access-control/catalog';
import { AuditService } from '../audit/audit.service';
import { FilesService } from '../files/files.service';
import type { FileMetadata, FileTarget, UploadedFileLike } from '../files/files.types';
import { canExecuteSql } from './assignable';
import { AssignmentEvents, type AssignmentEvent } from './assignment-events.service';
import type { CompleteDto, CreateAssignmentDto, EvidenceDto, LocationDto } from './dto';
import {
  NOW,
  RepeatedOperation,
  alreadyApplied,
  alreadyCreated,
  applyOnce,
  recordCreation,
  type FieldOperation,
} from './field-operation';
import { PushService } from './push.service';
import { TODAY_SQL } from './today';
import { attachmentScope } from '../requests/attachments';
import { RequestLink } from '../requests/request-link.service';
import type { RequestEvent } from '../requests/request-events.service';
import { DEFAULT_RULES, loadRules, type OperationRules } from '../settings/operation-rules';
import { assertOnSite } from './on-site';

/** A partir de esta antigüedad se anota en la auditoría que se hizo sin conexión. */
const OFFLINE_AFTER_MS = 60_000;

export const EVIDENCE_MAX_BYTES = 10 * 1024 * 1024;
/** Con más imprecisión que esto no se puede saber si está en el proyecto. */

const EVIDENCE_TARGET: FileTarget = {
  entityType: 'assignment',
  table: 'assignments',
  writableWhen: "e.status = 'in_progress'",
  notFoundMessage: 'La asignación no está en curso',
  collections: {
    evidences: {
      mimeTypes: ['image/jpeg', 'image/png', 'image/webp'],
      maxBytes: EVIDENCE_MAX_BYTES,
      maxFiles: DEFAULT_RULES.maxEvidences,
    },
  },
};

export interface AssignmentView {
  /** Reglas vigentes de la empresa; solo en el detalle. */
  rules?: OperationRules;
  /** Lo que puede hacer con ella quien la consulta. */
  actions?: string[];
  id: string;
  code: string;
  title: string;
  description: string | null;
  priority: string;
  status: string;
  overdue: boolean;
  hasNonCompliance: boolean;
  reopenedAt: Date | null;
  progress: number;
  startDate: string | null;
  dueDate: string;
  estimatedMinutes: number | null;
  startedAt: Date | null;
  completedAt: Date | null;
  projectId: string;
  projectName: string;
  projectCode: string;
  createdAt: Date;
  createdByName: string;
  areaId: string | null;
  areaName: string | null;
  subareaId: string | null;
  subareaName: string | null;
  assigneeId: string;
  assigneeName: string;
  evidencesCount: number;
  latitude: number | null;
  longitude: number | null;
  radiusMeters: number;
  tasks: { id: string; title: string; completed: boolean }[];
}

export interface NewAssignment {
  tenantId: string;
  createdBy: string;
  projectId: string;
  areaId?: string | null;
  assigneeId: string;
  title: string;
  description: string | null;
  priority: string;
  dueDate: string;
  startDate?: string | null;
  estimatedMinutes?: number | null;
  recurrentTaskId?: string;
  tasks: string[];
}

const SELECT = `
  SELECT a.id, 'A-' || to_char(a.number, 'FM999999000') AS code, a.title, a.description, a.priority, a.status,
         a.status IN ('pending', 'in_progress') AND a.due_date < ${TODAY_SQL} AS overdue,
         EXISTS (SELECT 1 FROM assignment_non_compliances n
                  WHERE n.assignment_id = a.id AND n.resolved_at IS NULL) AS "hasNonCompliance",
         (SELECT max(r.created_at) FROM assignment_reopenings r WHERE r.assignment_id = a.id) AS "reopenedAt",
         to_char(a.due_date, 'YYYY-MM-DD') AS "dueDate",
         to_char(a.start_date, 'YYYY-MM-DD') AS "startDate", a.estimated_minutes AS "estimatedMinutes", a.started_at AS "startedAt", a.completed_at AS "completedAt",
         a.project_id AS "projectId", p.name AS "projectName", p.code AS "projectCode",
         a.created_at AS "createdAt", trim(concat(c.first_name, ' ', c.last_name)) AS "createdByName",
         coalesce(pa.id, ar.id) AS "areaId", coalesce(pa.name, ar.name) AS "areaName",
         CASE WHEN pa.id IS NOT NULL THEN ar.id END AS "subareaId",
         CASE WHEN pa.id IS NOT NULL THEN ar.name END AS "subareaName",
         a.assignee_id AS "assigneeId", trim(concat(u.first_name, ' ', u.last_name)) AS "assigneeName",
         p.latitude, p.longitude, p.geofence_radius_m AS "radiusMeters",
         (SELECT count(*)::int FROM files f WHERE f.entity_type = 'assignment' AND f.entity_id = a.id) AS "evidencesCount",
         coalesce((SELECT json_agg(json_build_object('id', t.id, 'title', t.title, 'completed', t.completed_at IS NOT NULL)
                                   ORDER BY t.position)
                     FROM assignment_tasks t WHERE t.assignment_id = a.id), '[]') AS tasks
    FROM assignments a
    JOIN projects p ON p.id = a.project_id AND p.archived_at IS NULL
    JOIN users u ON u.id = a.assignee_id
    JOIN users c ON c.id = a.created_by
    LEFT JOIN areas ar ON ar.id = a.area_id
    LEFT JOIN areas pa ON pa.id = ar.parent_id
   WHERE a.tenant_id = $1`;

/** Las de los proyectos que alcanza (`null` = todos) y las propias. */
const visibleSql = (reach: string, me: string) =>
  `(${reach}::uuid[] IS NULL OR a.project_id = ANY(${reach}::uuid[]) OR a.assignee_id = ${me})`;

/**
 * Casos de uso de asignaciones. Con `assignments:read-all` se ven las de los proyectos que alcanza
 * ese permiso; las propias, siempre. Ejecutar (tomar, avanzar, fotografiar, completar) es solo del asignado.
 */
@Injectable()
export class AssignmentsService {
  constructor(
    private readonly dataSource: DataSource,
    private readonly access: AccessService,
    private readonly audit: AuditService,
    private readonly files: FilesService,
    private readonly events: AssignmentEvents,
    private readonly push: PushService,
    private readonly requestLink: RequestLink,
  ) {}

  /** Avisos de las asignaciones que puede ver. */
  async watch(user: AuthUser): Promise<Observable<AssignmentEvent>> {
    const reach = await this.access.reach(user, 'assignments:read-all');
    return this.events.watch(tenantOf(user)).pipe(
      concatMap(async (event) => {
        if (reach === null || event.assigneeId === user.userId) return [event];
        if (!reach.length) return [];
        const [found] = await this.dataSource.query(
          `SELECT 1 FROM assignments WHERE id = $1 AND project_id = ANY($2::uuid[])`,
          [event.assignmentId, reach],
        );
        return found ? [event] : [];
      }),
      mergeMap((events) => events),
    );
  }

  /** Cambiarla exige el permiso en su proyecto, no solo verla. */
  async allowed(user: AuthUser, id: string, permission: PermissionCode): Promise<AssignmentView> {
    const assignment = await this.get(user, id);
    await this.access.assertCanOn(user, permission, assignment.projectId);
    return assignment;
  }

  async list(user: AuthUser): Promise<AssignmentView[]> {
    const rows: AssignmentView[] = await this.dataSource.query(
      `${SELECT} AND ${visibleSql('$2', '$3')} ORDER BY a.number DESC LIMIT 200`,
      [tenantOf(user), await this.access.reach(user, 'assignments:read-all'), user.userId],
    );
    const actions = await this.access.actionsBy(user, 'assignments');
    return rows.map((row) => ({ ...withProgress(row), actions: actions(row.projectId) }));
  }

  async get(user: AuthUser, id: string): Promise<AssignmentView> {
    const [row] = await this.dataSource.query(
      `${SELECT} AND a.id = $2 AND ${visibleSql('$3', '$4')}`,
      [tenantOf(user), id, await this.access.reach(user, 'assignments:read-all'), user.userId],
    );
    if (!row) throw new NotFoundException('Asignación no encontrada');
    const actions = await this.access.actionsBy(user, 'assignments');
    return { ...withProgress(row), actions: actions(row.projectId), rules: await this.rules(user) };
  }

  private rules(user: AuthUser): Promise<OperationRules> {
    return loadRules(this.dataSource, tenantOf(user));
  }

  /** Personas de la empresa a quienes se puede asignar trabajo. */
  assignees(tenantId: string, userId: string | null = null): Promise<{ userId: string; name: string; email: string }[]> {
    return this.dataSource.query(
      `SELECT u.id AS "userId", trim(concat(u.first_name, ' ', u.last_name)) AS name, u.email
         FROM tenant_users tu
         JOIN users u ON u.id = tu.user_id AND u.status = 'active'
        WHERE tu.tenant_id = $1 AND tu.status = 'active' AND ($2::uuid IS NULL OR u.id = $2)
          AND ${canExecuteSql('tu')}
        ORDER BY name`,
      [tenantId, userId],
    );
  }

  /** Comentarios rápidos que la empresa configuró para el cierre de asignaciones. */
  async quickComments(tenantId: string): Promise<string[]> {
    const [row] = await this.dataSource.query(
      `SELECT quick_comments AS "quickComments" FROM tenant_settings WHERE tenant_id = $1`,
      [tenantId],
    );
    return Array.isArray(row?.quickComments) ? row.quickComments : [];
  }

  async create(
    user: AuthUser,
    dto: CreateAssignmentDto,
    ip: string | null,
    operation = NOW,
    permission: PermissionCode = 'assignments:create',
  ): Promise<AssignmentView> {
    const tenantId = tenantOf(user);
    const existing = await alreadyCreated(this.dataSource, user.userId, operation);
    if (existing) return this.get(user, existing);
    await this.access.assertCanOn(user, permission, dto.projectId);
    if (!(await this.assignees(tenantId, dto.assigneeId)).length) {
      throw new BadRequestException('Elige un usuario activo de la empresa');
    }
    if (dto.startDate && dto.startDate > dto.dueDate) {
      throw new BadRequestException('La fecha límite no puede ser anterior a la de inicio');
    }
    const { id, repeated } = await this.dataSource.transaction(async (tx) => {
      // Bloquear el tenant serializa la numeración.
      await tx.query(`SELECT 1 FROM tenants WHERE id = $1 FOR UPDATE`, [tenantId]);
      // Con el bloqueo, una repetición en paralelo ya se ve.
      const created = await alreadyCreated(tx, user.userId, operation);
      if (created) return { id: created, repeated: true };
      const [project] = await tx.query(
        `SELECT latitude FROM projects WHERE id = $1 AND tenant_id = $2 AND archived_at IS NULL`,
        [dto.projectId, tenantId],
      );
      if (!project) throw new BadRequestException('El proyecto no existe');
      if (project.latitude === null) {
        throw new BadRequestException('Define la ubicación del proyecto antes de asignar trabajo');
      }
      if (dto.areaId) {
        const [area] = await tx.query(`SELECT 1 FROM areas WHERE id = $1 AND project_id = $2`, [
          dto.areaId,
          dto.projectId,
        ]);
        if (!area) throw new BadRequestException('El área no existe en este proyecto');
      }
      const titles = (dto.tasks ?? []).map((t) => t.trim()).filter(Boolean);
      const newId = await this.insert(tx, {
        ...dto,
        tenantId,
        createdBy: user.userId,
        description: dto.description?.trim() || null,
        tasks: titles.length ? titles : [dto.title],
      });
      const at = await recordCreation(tx, user.userId, newId, operation);
      await this.log(tx, 'assignment.created', user, newId, ip, {
        assigneeId: dto.assigneeId,
        ...(operation.ageMs > OFFLINE_AFTER_MS && { performedAt: at }),
      });
      return { id: newId, repeated: false };
    });

    const created = await this.get(user, id);
    if (!repeated) this.announceNew(tenantId, created);
    return created;
  }

  /** Inserta la asignación y sus tareas. Requiere el tenant bloqueado para numerar. */
  async insert(tx: EntityManager, data: NewAssignment): Promise<string> {
    const [row] = await tx.query(
      `INSERT INTO assignments
         (tenant_id, project_id, area_id, assignee_id, created_by, number, title, description, priority, due_date,
          start_date, estimated_minutes, recurrent_task_id, occurrence_date)
       VALUES ($1, $2, $3, $4, $5,
               (SELECT coalesce(max(number), 0) + 1 FROM assignments WHERE tenant_id = $1),
               $6, $7, $8, $9, $10, $11, $12, $13)
       RETURNING id`,
      [data.tenantId, data.projectId, data.areaId ?? null, data.assigneeId, data.createdBy, data.title,
       data.description, data.priority, data.dueDate, data.startDate ?? null, data.estimatedMinutes ?? null,
       data.recurrentTaskId ?? null, data.recurrentTaskId ? data.dueDate : null],
    );
    for (const [position, title] of data.tasks.entries()) {
      await tx.query(`INSERT INTO assignment_tasks (assignment_id, title, position) VALUES ($1, $2, $3)`, [
        row.id,
        title,
        position,
      ]);
    }
    return row.id as string;
  }

  /** Avisa en vivo y por push al colaborador. */
  announceNew(
    tenantId: string,
    a: { id: string; assigneeId: string; code: string; title: string; projectName: string },
  ): void {
    this.events.publish({ tenantId, assigneeId: a.assigneeId, assignmentId: a.id, type: 'created' });
    // Sin esperar: el servicio push no debe demorar la respuesta.
    void this.push.send(a.assigneeId, tenantId, {
      category: 'assignments',
      title: `Nueva asignación ${a.code}`,
      body: `${a.title} · ${a.projectName}`,
      url: `/app/assignments/${a.id}`,
    });
  }

  async start(user: AuthUser, id: string, ip: string | null, location: LocationDto = {}, operation = NOW) {
    if (await alreadyApplied(this.dataSource, user.userId, id, operation)) return this.get(user, id);
    const rules = await this.rules(user);
    if (rules.requireLocationToStart) assertOnSite(await this.own(user, id), location, rules);
    return this.execute(user, id, ip, 'assignment.started', 'pending', operation, async (tx, at) => {
      await tx.query(`UPDATE assignments SET status = 'in_progress', started_at = $2 WHERE id = $1`, [id, at]);
    });
  }

  toggleTask(
    user: AuthUser,
    id: string,
    taskId: string,
    completed: boolean,
    ip: string | null,
    operation = NOW,
  ) {
    return this.execute(user, id, ip, 'assignment.progressed', 'in_progress', operation, async (tx, at) => {
      const [, count] = await tx.query(
        `UPDATE assignment_tasks SET completed_at = CASE WHEN $3::boolean THEN $4::timestamptz END
          WHERE id = $1 AND assignment_id = $2`,
        [taskId, id, completed, at],
      );
      if (!count) throw new NotFoundException('Tarea no encontrada');
    });
  }

  async complete(user: AuthUser, id: string, ip: string | null, dto: CompleteDto, operation = NOW) {
    if (await alreadyApplied(this.dataSource, user.userId, id, operation)) return this.get(user, id);
    const comment = dto.comment?.trim();
    if (!comment) throw new BadRequestException('Agrega una observación para finalizar');
    const location: LocationDto = {
      latitude: dto.latitude,
      longitude: dto.longitude,
      accuracy: dto.accuracy,
    };
    const current = await this.own(user, id);
    if (current.status === 'stand_by') {
      throw new ConflictException('La asignación está en espera; reanúdala para poder finalizar');
    }
    const rules = await this.rules(user);
    if (rules.requireLocationToComplete) assertOnSite(current, location, rules);
    let resolved: RequestEvent | null = null;
    let applied = false;
    const assignment = await this.execute(user, id, ip, 'assignment.completed', 'in_progress', operation, async (tx, at) => {
      applied = true;
      const [{ pending }] = await tx.query(
        `SELECT count(*)::int AS pending FROM assignment_tasks WHERE assignment_id = $1 AND completed_at IS NULL`,
        [id],
      );
      if (pending) throw new ConflictException(`Quedan ${pending} tarea(s) por completar`);
      const [{ photos }] = await tx.query(
        `SELECT count(*)::int AS photos FROM files WHERE entity_type = 'assignment' AND entity_id = $1`,
        [id],
      );
      if (photos < rules.minEvidences) {
        throw new ConflictException(`Sube al menos ${rules.minEvidences} fotos antes de completar`);
      }
      await tx.query(`UPDATE assignments SET status = 'completed', completed_at = $2 WHERE id = $1`, [id, at]);
      // La constancia del cierre queda en Novedades y observaciones.
      await tx.query(
        `INSERT INTO assignment_feedback (id, assignment_id, parent_id, author_id, category, comment, created_at)
         VALUES (coalesce($4::uuid, gen_random_uuid()), $1, NULL, $2, 'finalizacion', $3, $5)`,
        [id, user.userId, comment, operation.id, at],
      );
      // Completar subsana los incumplimientos pendientes; quedan en el historial.
      await tx.query(
        `UPDATE assignment_non_compliances SET resolved_at = now() WHERE assignment_id = $1 AND resolved_at IS NULL`,
        [id],
      );
      // Sin autor = aprobada por el sistema. Si se habían pedido correcciones, hace falta una foto posterior.
      if (rules.autoApproveEvidence) {
        await tx.query(
          `INSERT INTO evidence_reviews (assignment_id, status)
           SELECT $1::uuid, 'approved'
            WHERE EXISTS (SELECT 1 FROM files WHERE entity_type = 'assignment' AND entity_id = $1::uuid
                             AND collection = 'evidences')
           ON CONFLICT (assignment_id) DO UPDATE
              SET status = 'approved', note = NULL, deadline = NULL, reviewed_by = NULL, reviewed_at = now()
            WHERE evidence_reviews.status <> 'rejected'
               OR EXISTS (SELECT 1 FROM files WHERE entity_type = 'assignment' AND entity_id = $1::uuid
                             AND collection = 'evidences' AND created_at > evidence_reviews.reviewed_at)`,
          [id],
        );
      }
      if (rules.autoResolveRequest) resolved = await this.requestLink.resolve(tx, id, user.userId);
    });
    // Repetida en paralelo: quien la aplicó ya avisó.
    if (!applied) return assignment;
    this.requestLink.publish(resolved);
    await this.announceCompleted(user, assignment.id);
    return assignment;
  }

  /** Quien la creó se entera de que ya hay evidencias para ver. */
  private async announceCompleted(user: AuthUser, id: string) {
    const [a] = await this.dataSource.query(
      `SELECT a.created_by AS "createdBy", a.number, a.title,
              (SELECT count(*)::int FROM files f WHERE f.entity_type = 'assignment' AND f.entity_id = a.id
                  AND f.collection = 'evidences') AS photos
         FROM assignments a WHERE a.id = $1`,
      [id],
    );
    if (a.createdBy === user.userId) return;
    void this.push.send(a.createdBy, tenantOf(user), {
      category: 'evidence',
      title: `A-${String(a.number).padStart(3, '0')} completada`,
      body: `${a.title} · ${a.photos} foto(s) de evidencia`,
      url: `/app/assignments/${id}`,
    });
  }

  /** Fotos que envió el solicitante, si la asignación nació de una novedad. */
  async requestPhotos(user: AuthUser, id: string) {
    await this.get(user, id);
    const tenantId = tenantOf(user);
    const [request] = await this.dataSource.query(
      `SELECT id FROM requests WHERE assignment_id = $1 AND tenant_id = $2`,
      [id, tenantId],
    );
    return request ? this.files.list(attachmentScope(tenantId, request.id)) : [];
  }

  async evidences(user: AuthUser, id: string) {
    await this.get(user, id);
    return this.files.list(this.evidenceScope(user, id));
  }

  async addEvidence(
    user: AuthUser,
    id: string,
    file: UploadedFileLike | undefined,
    dto: EvidenceDto,
    ip: string | null,
    operation: FieldOperation = NOW,
  ) {
    if (await alreadyApplied(this.dataSource, user.userId, id, operation)) return this.evidenceOf(user, id, operation);
    const assignment = await this.own(user, id);
    if (assignment.status !== 'in_progress') throw new ConflictException('Toma la asignación antes de subir fotos');
    const rules = await this.rules(user);
    const distance = assertOnSite(assignment, dto, rules);
    const metadata: FileMetadata = {
      latitude: String(dto.latitude),
      longitude: String(dto.longitude),
      accuracy: String(Math.round(dto.accuracy)),
      distanceMeters: String(distance),
    };
    try {
      const [view] = await this.files.upload(
        this.evidenceScope(user, id, rules.maxEvidences),
        file ? [file] : [],
        metadata,
        user,
        ip,
        async (tx) => {
          const at = await applyOnce(tx, user.userId, id, 'evidence.uploaded', operation, true);
          // `created_at` sigue siendo cuándo llegó: de él depende qué fotos faltan por revisar.
          metadata.capturedAt = at.toISOString();
          if (operation.id) metadata.operationId = operation.id;
        },
      );
      this.publish(user, assignment, 'updated');
      return view;
    } catch (error) {
      if (error instanceof RepeatedOperation) return this.evidenceOf(user, id, operation);
      throw error;
    }
  }

  /** La foto que dejó una operación ya aplicada. */
  private async evidenceOf(user: AuthUser, id: string, operation: FieldOperation) {
    const photos = await this.evidences(user, id);
    return photos.find((photo) => photo.metadata.operationId === operation.id) ?? null;
  }

  evidenceScope(user: AuthUser, id: string, maxFiles: number = DEFAULT_RULES.maxEvidences) {
    const evidences = { ...EVIDENCE_TARGET.collections.evidences, maxFiles };
    const target: FileTarget = { ...EVIDENCE_TARGET, collections: { evidences } };
    return { tenantId: tenantOf(user), target, entityId: id, collection: 'evidences' };
  }

  private async own(user: AuthUser, id: string): Promise<AssignmentView> {
    const assignment = await this.get(user, id);
    if (assignment.assigneeId !== user.userId) {
      throw new ForbiddenException('Solo el usuario asignado puede ejecutarla');
    }
    return assignment;
  }

  private async execute(
    user: AuthUser,
    id: string,
    ip: string | null,
    action: string,
    requiredStatus: 'pending' | 'in_progress',
    operation: FieldOperation,
    work: (tx: EntityManager, at: Date) => Promise<void>,
  ): Promise<AssignmentView> {
    await this.own(user, id);
    const repeated = await this.dataSource.transaction(async (tx) => {
      const [row] = await tx.query(`SELECT status FROM assignments WHERE id = $1 FOR UPDATE`, [id]);
      // Con la fila bloqueada, una repetición en paralelo ya se ve.
      if (await alreadyApplied(tx, user.userId, id, operation)) return true;
      if (row.status !== requiredStatus) {
        throw new ConflictException(
          requiredStatus === 'pending' ? 'La asignación ya fue tomada o cerrada' : 'La asignación no está en curso',
        );
      }
      const at = await applyOnce(tx, user.userId, id, action, operation, requiredStatus === 'in_progress');
      await work(tx, at);
      await tx.query(`UPDATE assignments SET updated_at = now() WHERE id = $1`, [id]);
      await this.log(tx, action, user, id, ip, operation.ageMs > OFFLINE_AFTER_MS ? { performedAt: at } : undefined);
      return false;
    });
    const updated = await this.get(user, id);
    if (!repeated) this.publish(user, updated, 'updated');
    return updated;
  }

  private publish(user: AuthUser, a: AssignmentView, type: 'created' | 'updated') {
    this.events.publish({ tenantId: tenantOf(user), assigneeId: a.assigneeId, assignmentId: a.id, type });
  }

  private log(
    tx: EntityManager,
    action: string,
    user: AuthUser,
    id: string,
    ip: string | null,
    metadata?: Record<string, unknown>,
  ) {
    return this.audit.log(
      { action, actorId: user.userId, tenantId: tenantOf(user), entityType: 'assignment', entityId: id, ip, metadata },
      tx,
    );
  }
}

function withProgress(row: AssignmentView): AssignmentView {
  const done = row.tasks.filter((t) => t.completed).length;
  const partial = row.tasks.length ? Math.round((done / row.tasks.length) * 100) : 0;
  return { ...row, progress: row.status === 'completed' ? 100 : partial };
}
