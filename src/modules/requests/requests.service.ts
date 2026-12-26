import { BadRequestException, ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { DataSource, EntityManager } from 'typeorm';
import type { AuthUser } from '../../common/auth/auth-user';
import { tenantOf } from '../../common/auth/tenant-of';
import { AccessService } from '../access-control/access.service';
import { AssignmentsService } from '../assignments/assignments.service';
import { AuditService } from '../audit/audit.service';
import { FilesService } from '../files/files.service';
import { attachmentScope } from './attachments';
import type { ActivityDto, ChangeStatusDto, ConvertDto } from './dto';
import { observationPhotos } from './observations';
import { RequestEvents } from './request-events.service';

const PRIORITY: Record<string, string> = { low: 'Baja', medium: 'Media', high: 'Alta', urgent: 'Alta' };

const SELECT = `
  SELECT r.id, r.code AS radicado, r.tenant_id AS "tenantId", r.project_id AS "projectId",
         p.name AS "projectName", r.requester_name AS "requesterName", r.requester_email AS "requesterEmail",
         r.requester_phone AS "requesterPhone", r.space_location AS "spaceLocation", r.category, r.description,
         r.status, r.priority, r.assignee_id AS "assignedEmployeeId",
         nullif(trim(concat(u.first_name, ' ', u.last_name)), '') AS "assignedEmployeeName",
         r.assignment_id AS "associatedAssignmentId",
         'A-' || to_char(g.number, 'FM999999000') AS "associatedAssignmentCode",
         r.rejection_reason AS "rejectionReason", r.resolution_description AS "resolutionDescription",
         r.tracking_token AS "privateTrackingToken", r.created_at AS "createdAt", r.updated_at AS "updatedAt",
         r.resolved_at AS "resolvedAt", r.closed_at AS "closedAt"
    FROM requests r
    JOIN projects p ON p.id = r.project_id AND p.archived_at IS NULL
    LEFT JOIN users u ON u.id = r.assignee_id
    LEFT JOIN assignments g ON g.id = r.assignment_id
   WHERE r.tenant_id = $1`;

/** Bandeja interna de solicitudes. */
@Injectable()
export class RequestsService {
  constructor(
    private readonly dataSource: DataSource,
    private readonly access: AccessService,
    private readonly assignments: AssignmentsService,
    private readonly audit: AuditService,
    private readonly files: FilesService,
    private readonly events: RequestEvents,
  ) {}

  async watch(user: AuthUser) {
    return this.events.watch(tenantOf(user), await this.ownOnly(user));
  }

  async list(user: AuthUser) {
    return this.dataSource.query(
      `${SELECT} AND ($2::uuid IS NULL OR r.assignee_id = $2) ORDER BY r.created_at DESC LIMIT 300`,
      [tenantOf(user), await this.ownOnly(user)],
    );
  }

  async get(user: AuthUser, id: string) {
    const request = await this.find(user, id);
    const activities = await this.dataSource.query(
      `SELECT a.id, a.request_id AS "requestId", a.type, a.author_id AS "authorId", a.content, a.metadata,
              a.created_at AS "createdAt",
              CASE WHEN a.type = 'client_observation' THEN $3
                   ELSE coalesce(nullif(trim(concat(u.first_name, ' ', u.last_name)), ''), 'Portal público')
              END AS "authorName"
         FROM request_activities a LEFT JOIN users u ON u.id = a.author_id
        WHERE a.request_id = $1 AND ($2::boolean OR a.type <> 'internal_note')
        ORDER BY a.created_at DESC`,
      [id, (await this.ownOnly(user)) === null, request.requesterName],
    );
    const photos = await observationPhotos(this.files, tenantOf(user), id);
    const attachments = await this.files.list(attachmentScope(tenantOf(user), id));
    return {
      ...request,
      activities: activities.map((a: { id: string }) => ({ ...a, attachments: photos.get(a.id) ?? [] })),
      attachments: attachments.map((f) => ({
        id: f.id, name: f.fileName, mimeType: f.mimeType, sizeBytes: f.sizeBytes, url: f.url,
      })),
    };
  }

  async changeStatus(user: AuthUser, id: string, dto: ChangeStatusDto, ip: string | null) {
    const { status, note } = dto;
    if ((status === 'REJECTED' || status === 'RESOLVED') && !note) {
      throw new BadRequestException(status === 'REJECTED' ? 'Indica el motivo del rechazo' : 'Describe la solución');
    }
    const before = await this.find(user, id);
    if (before.status === status) return this.get(user, id);
    await this.change(user, id, ip, 'request.status_changed', async (tx) => {
      await tx.query(
        `UPDATE requests
            SET status = $2::varchar,
                rejection_reason = CASE WHEN $2::varchar = 'REJECTED' THEN $3::text ELSE rejection_reason END,
                resolution_description = CASE WHEN $2::varchar = 'RESOLVED' THEN $3::text
                                              ELSE resolution_description END,
                resolved_at = CASE WHEN $2::varchar = 'RESOLVED' THEN now() ELSE resolved_at END,
                closed_at = CASE WHEN $2::varchar = 'CLOSED' THEN now() ELSE closed_at END
          WHERE id = $1`,
        [id, status, note || null],
      );
      await this.activity(tx, id, 'status_change', user, note || `Estado cambiado a ${status}.`, {
        previousStatus: before.status,
        newStatus: status,
      });
    });
    return this.get(user, id);
  }

  async assign(user: AuthUser, id: string, employeeId: string, ip: string | null) {
    await this.find(user, id);
    const [employee] = await this.assignments.assignees(tenantOf(user), employeeId);
    if (!employee) throw new BadRequestException('Elige un colaborador activo de la empresa');
    await this.change(user, id, ip, 'request.assigned', async (tx) => {
      await tx.query(
        `UPDATE requests SET assignee_id = $2, status = CASE WHEN status = 'RECEIVED' THEN 'ASSIGNED' ELSE status END
          WHERE id = $1`,
        [id, employeeId],
      );
      await this.activity(tx, id, 'assignment_change', user, `Solicitud asignada a ${employee.name}.`, {
        assignedToName: employee.name,
      });
    });
    return this.get(user, id);
  }

  async addActivity(user: AuthUser, id: string, dto: ActivityDto, ip: string | null) {
    await this.find(user, id);
    await this.change(user, id, ip, `request.${dto.type}`, async (tx) => {
      await this.activity(tx, id, dto.type, user, dto.content);
    });
    return this.get(user, id);
  }

  async convert(user: AuthUser, id: string, dto: ConvertDto, ip: string | null) {
    await this.find(user, id);
    await this.change(user, id, ip, 'request.converted', async (tx) => {
      // La fila queda bloqueada: dos clics no crean dos asignaciones.
      const [request] = await tx.query(`SELECT * FROM requests WHERE id = $1`, [id]);
      if (request.assignment_id) throw new ConflictException('La solicitud ya tiene una asignación');
      const assignment = await this.assignments.create(
        user,
        {
          projectId: request.project_id,
          areaId: dto.areaId,
          assigneeId: dto.assigneeId,
          title: dto.title,
          description: `${request.code} (${request.space_location}): ${request.description}`.slice(0, 2000),
          priority: PRIORITY[request.priority],
          dueDate: dto.dueDate,
          estimatedMinutes: dto.estimatedMinutes,
        },
        ip,
      );
      await tx.query(
        `UPDATE requests
            SET assignment_id = $2, assignee_id = $3,
                status = CASE WHEN status IN ('RECEIVED', 'IN_REVIEW') THEN 'ASSIGNED' ELSE status END
          WHERE id = $1`,
        [id, assignment.id, dto.assigneeId],
      );
      await this.activity(tx, id, 'converted_to_assignment', user,
        `Solicitud convertida en la asignación «${assignment.title}» (${assignment.code}).`,
        { assignmentId: assignment.id, assignmentCode: assignment.code });
    });
    return this.get(user, id);
  }

  /** Quien no gestiona solicitudes solo ve las que tiene asignadas, y sin notas internas. */
  private async ownOnly(user: AuthUser): Promise<string | null> {
    const access = await this.access.getAccess(user);
    return access?.permissions.includes('requests:manage') ? null : user.userId;
  }

  private async find(user: AuthUser, id: string) {
    const [row] = await this.dataSource.query(
      `${SELECT} AND r.id = $2 AND ($3::uuid IS NULL OR r.assignee_id = $3)`,
      [tenantOf(user), id, await this.ownOnly(user)],
    );
    if (!row) throw new NotFoundException('Solicitud no encontrada');
    return row;
  }

  private async change(
    user: AuthUser,
    id: string,
    ip: string | null,
    action: string,
    work: (tx: EntityManager) => Promise<void>,
  ): Promise<void> {
    const userIds = await this.dataSource.transaction(async (tx) => {
      const lock = `SELECT assignee_id AS "userId" FROM requests WHERE id = $1 FOR UPDATE`;
      const [before] = await tx.query(lock, [id]);
      await work(tx);
      await tx.query(`UPDATE requests SET updated_at = now() WHERE id = $1`, [id]);
      await this.audit.log(
        { action, actorId: user.userId, tenantId: tenantOf(user), entityType: 'request', entityId: id, ip },
        tx,
      );
      const [after] = await tx.query(lock, [id]);
      return [before.userId, after.userId];
    });
    // Después de confirmar: quien recargue ya ve el cambio.
    this.events.publish({
      tenantId: tenantOf(user),
      requestId: id,
      userIds,
      isPublic: action !== 'request.internal_note',
    });
  }

  private activity(
    tx: EntityManager,
    id: string,
    type: string,
    user: AuthUser,
    content: string,
    metadata: Record<string, unknown> = {},
  ) {
    return tx.query(
      `INSERT INTO request_activities (request_id, type, author_id, content, metadata) VALUES ($1, $2, $3, $4, $5)`,
      [id, type, user.userId, content, JSON.stringify(metadata)],
    );
  }
}
