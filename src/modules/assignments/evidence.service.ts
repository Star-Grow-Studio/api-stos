import { Injectable, NotFoundException } from '@nestjs/common';
import { DataSource } from 'typeorm';
import type { AuthUser } from '../../common/auth/auth-user';
import { tenantOf } from '../../common/auth/tenant-of';
import { AccessService } from '../access-control/access.service';
import { gives, intersection, reachOf, union, type Reach } from '../access-control/project-reach';
import { AuditService } from '../audit/audit.service';
import { FilesService } from '../files/files.service';
import { AssignmentsService } from './assignments.service';
import type { CorrectionsDto } from './dto';
import { NonComplianceService } from './non-compliance.service';
import { today } from './today';

interface EvidenceRow {
  id: string;
  lastUploadAt: Date;
  assignmentStatus: string;
  reviewStatus: 'approved' | 'rejected' | null;
  reviewedAt: Date | null;
  [key: string]: unknown;
}

const SELECT = `
  SELECT a.id, 'A-' || to_char(a.number, 'FM999999000') AS code, a.title, a.description, a.status AS "assignmentStatus",
         a.project_id AS "projectId", p.name AS "projectName", p.code AS "projectCode",
         coalesce(pa.name, ar.name) AS "areaName", CASE WHEN pa.id IS NOT NULL THEN ar.name END AS "subareaName",
         a.assignee_id AS "authorId", trim(concat(u.first_name, ' ', u.last_name)) AS "authorName",
         u.job_title AS "authorRole",
         f.first_at AS "createdAt", f.last_at AS "lastUploadAt", f.total_bytes AS "fileSizeBytes",
         r.status AS "reviewStatus", r.note, to_char(r.deadline, 'YYYY-MM-DD') AS deadline,
         r.reviewed_at AS "reviewedAt", trim(concat(rv.first_name, ' ', rv.last_name)) AS "reviewedBy",
         coalesce((SELECT json_agg(json_build_object(
                     'id', c.id, 'content', c.content, 'createdAt', c.created_at,
                     'authorName', trim(concat(cu.first_name, ' ', cu.last_name))) ORDER BY c.created_at)
                     FROM evidence_comments c JOIN users cu ON cu.id = c.author_id
                    WHERE c.assignment_id = a.id), '[]') AS comments
    FROM assignments a
    JOIN LATERAL (
         SELECT min(created_at) AS first_at, max(created_at) AS last_at, sum(file_size_bytes)::int AS total_bytes
           FROM files WHERE tenant_id = a.tenant_id AND entity_type = 'assignment' AND entity_id = a.id
            AND collection = 'evidences' HAVING count(*) > 0) f ON true
    JOIN projects p ON p.id = a.project_id AND p.archived_at IS NULL
    JOIN users u ON u.id = a.assignee_id
    LEFT JOIN areas ar ON ar.id = a.area_id
    LEFT JOIN areas pa ON pa.id = ar.parent_id
    LEFT JOIN evidence_reviews r ON r.assignment_id = a.id
    LEFT JOIN users rv ON rv.id = r.reviewed_by
   WHERE a.tenant_id = $1`;

/**
 * Evidencias agrupadas por asignación. Quien ejecuta labores ve las suyas; quien consulta o ve las
 * asignaciones del equipo, las de los proyectos que alcanza.
 */
@Injectable()
export class EvidenceService {
  constructor(
    private readonly dataSource: DataSource,
    private readonly access: AccessService,
    private readonly audit: AuditService,
    private readonly files: FilesService,
    private readonly assignments: AssignmentsService,
    private readonly nonCompliance: NonComplianceService,
  ) {}

  async list(user: AuthUser) {
    const rows = await this.query(user);
    const actions = await this.access.actionsBy(user, 'evidence');
    return Promise.all(
      rows.map(async (row) => ({ ...(await this.view(user, row)), actions: actions(row.projectId as string) })),
    );
  }

  async get(user: AuthUser, id: string) {
    const [row] = await this.query(user, id);
    if (!row) throw new NotFoundException('Evidencia no encontrada');
    const actions = await this.access.actionsBy(user, 'evidence');
    return { ...(await this.view(user, row)), actions: actions(row.projectId as string) };
  }

  async approve(user: AuthUser, id: string, ip: string | null) {
    await this.reviewed(user, id);
    await this.saveReview(user, id, 'approved', null, null, ip);
    return this.get(user, id);
  }

  /** Si la labor ya estaba cerrada se reabre, para que se puedan tomar las fotos nuevas. */
  async requestCorrections(user: AuthUser, id: string, dto: CorrectionsDto, ip: string | null) {
    const evidence = await this.reviewed(user, id);
    const dueDate = dto.dueDate ?? today();
    if (evidence.assignmentStatus === 'completed') {
      await this.nonCompliance.reopen(user, id, { reason: dto.reason, dueDate }, ip, 'evidence:review');
    }
    await this.saveReview(user, id, 'rejected', dto.reason, dto.dueDate ?? null, ip);
    return this.get(user, id);
  }

  async comment(user: AuthUser, id: string, content: string) {
    await this.get(user, id);
    await this.dataSource.query(
      `INSERT INTO evidence_comments (assignment_id, author_id, content) VALUES ($1, $2, $3)`,
      [id, user.userId, content],
    );
    return this.get(user, id);
  }

  /** Proyectos de los que ve las evidencias de todos; las propias se ven siempre. */
  private async reach(user: AuthUser): Promise<Reach> {
    const grants = await this.access.grants(user);
    const reads = reachOf(grants, (g) => gives(g, 'evidence:read'));
    const team = reachOf(grants, (g) => gives(g, 'assignments:read-all'));
    // El grupo que sube evidencias es el de quien ejecuta: por sí solo no muestra las de los demás.
    const consults = reachOf(grants, (g) => gives(g, 'evidence:read') && (g.isAdmin || !gives(g, 'evidence:upload')));
    return union(consults, intersection(reads, team));
  }

  /** Revisar exige poder hacerlo en su proyecto, no solo verla. */
  private async reviewed(user: AuthUser, id: string) {
    const [row] = await this.query(user, id);
    if (!row) throw new NotFoundException('Evidencia no encontrada');
    await this.access.assertCanOn(user, 'evidence:review', row.projectId as string);
    return row;
  }

  private async query(user: AuthUser, id?: string): Promise<EvidenceRow[]> {
    const reach = await this.reach(user);
    const params: unknown[] = [tenantOf(user), reach, user.userId];
    let where = ` AND ($2::uuid[] IS NULL OR a.project_id = ANY($2) OR a.assignee_id = $3)`;
    if (id) where += ` AND a.id = $${params.push(id)}`;
    return this.dataSource.query(`${SELECT}${where} ORDER BY f.last_at DESC LIMIT 100`, params);
  }

  private async view(user: AuthUser, { reviewStatus, reviewedAt, ...row }: EvidenceRow) {
    const photos = await this.files.list(this.assignments.evidenceScope(user, row.id));
    // Una foto posterior a la revisión deja la evidencia de nuevo pendiente.
    const reviewed = reviewStatus && reviewedAt && reviewedAt >= row.lastUploadAt;
    const last = photos.at(-1);
    return {
      ...row,
      status: reviewed ? reviewStatus : 'pending',
      reviewedAt,
      // Una foto tomada sin conexión llega después.
      capturedAt: last?.metadata.capturedAt ?? row.lastUploadAt,
      latitude: last?.metadata.latitude ? Number(last.metadata.latitude) : null,
      longitude: last?.metadata.longitude ? Number(last.metadata.longitude) : null,
      mimeType: last?.mimeType ?? 'image/jpeg',
      photos: photos.map((p) => p.url),
    };
  }

  private async saveReview(
    user: AuthUser,
    id: string,
    status: 'approved' | 'rejected',
    note: string | null,
    deadline: string | null,
    ip: string | null,
  ) {
    await this.dataSource.query(
      `INSERT INTO evidence_reviews (assignment_id, status, note, deadline, reviewed_by)
       VALUES ($1, $2, $3, $4, $5)
       ON CONFLICT (assignment_id) DO UPDATE
          SET status = $2, note = $3, deadline = $4, reviewed_by = $5, reviewed_at = now()`,
      [id, status, note, deadline, user.userId],
    );
    await this.audit.log({
      action: `evidence.${status}`,
      actorId: user.userId,
      tenantId: tenantOf(user),
      entityType: 'assignment',
      entityId: id,
      ip,
    });
  }
}
