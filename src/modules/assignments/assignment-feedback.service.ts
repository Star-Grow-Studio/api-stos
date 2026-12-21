import { ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { DataSource } from 'typeorm';
import type { AuthUser } from '../../common/auth/auth-user';
import { tenantOf } from '../../common/auth/tenant-of';
import { AccessService } from '../access-control/access.service';
import { AuditService } from '../audit/audit.service';
import { AssignmentEvents } from './assignment-events.service';
import { AssignmentsService } from './assignments.service';
import { PushService } from './push.service';

export interface FeedbackReply {
  id: string;
  comment: string;
  createdAt: string;
  authorName: string;
  authorRole: string | null;
}

export interface FeedbackPost extends FeedbackReply {
  category: string;
  replies: FeedbackReply[];
}

/**
 * Bitácora de la asignación. La lee quien puede verla; publican y responden el asignado y
 * quienes pueden crear asignaciones. No se edita ni se borra.
 */
@Injectable()
export class AssignmentFeedbackService {
  constructor(
    private readonly dataSource: DataSource,
    private readonly assignments: AssignmentsService,
    private readonly access: AccessService,
    private readonly audit: AuditService,
    private readonly events: AssignmentEvents,
    private readonly push: PushService,
  ) {}

  /** Publicaciones, las más recientes primero, con sus respuestas en orden. */
  async list(user: AuthUser, assignmentId: string): Promise<FeedbackPost[]> {
    await this.assignments.get(user, assignmentId);
    const rows: (FeedbackPost & { parentId: string | null })[] = await this.dataSource.query(
      `SELECT f.id, f.parent_id AS "parentId", f.category, f.comment, f.created_at AS "createdAt",
              trim(concat(u.first_name, ' ', u.last_name)) AS "authorName", r.name AS "authorRole"
         FROM assignment_feedback f
         JOIN assignments a ON a.id = f.assignment_id
         JOIN users u ON u.id = f.author_id
         LEFT JOIN tenant_users tu ON tu.tenant_id = a.tenant_id AND tu.user_id = f.author_id
         LEFT JOIN roles r ON r.id = tu.role_id
        WHERE f.assignment_id = $1
        ORDER BY f.created_at`,
      [assignmentId],
    );
    return rows
      .filter((row) => !row.parentId)
      .map(({ parentId: _, ...post }) => ({
        ...post,
        replies: rows.filter((row) => row.parentId === post.id),
      }))
      .reverse();
  }

  async add(
    user: AuthUser,
    assignmentId: string,
    entry: { comment: string; category?: string; parentId?: string },
    ip: string | null,
  ): Promise<FeedbackPost[]> {
    const assignment = await this.assignments.get(user, assignmentId);
    const isAssignee = assignment.assigneeId === user.userId;
    if (!isAssignee && !(await this.access.getAccess(user))?.permissions.includes('assignments:create')) {
      throw new ForbiddenException('Solo el colaborador asignado o un administrador pueden publicar');
    }

    await this.dataSource.transaction(async (tx) => {
      if (entry.parentId) {
        const [parent] = await tx.query(
          `SELECT 1 FROM assignment_feedback WHERE id = $1 AND assignment_id = $2 AND parent_id IS NULL`,
          [entry.parentId, assignmentId],
        );
        if (!parent) throw new NotFoundException('Publicación no encontrada');
      }
      await tx.query(
        `INSERT INTO assignment_feedback (assignment_id, parent_id, author_id, category, comment)
         VALUES ($1, $2, $3, $4, $5)`,
        [assignmentId, entry.parentId ?? null, user.userId, entry.category ?? null, entry.comment],
      );
      await this.audit.log(
        {
          action: entry.parentId ? 'assignment.feedback_replied' : 'assignment.feedback_posted',
          actorId: user.userId,
          tenantId: tenantOf(user),
          entityType: 'assignment',
          entityId: assignmentId,
          ip,
        },
        tx,
      );
    });

    this.events.publish({
      tenantId: tenantOf(user),
      assigneeId: assignment.assigneeId,
      assignmentId,
      type: 'updated',
    });
    // Se avisa a la otra parte: al creador si escribe el asignado, y al revés.
    const recipient = isAssignee ? await this.creatorOf(assignmentId) : assignment.assigneeId;
    if (recipient !== user.userId) {
      void this.push.send(recipient, tenantOf(user), {
        category: 'assignments',
        title: `${entry.parentId ? 'Respuesta' : 'Novedad'} en ${assignment.code}`,
        body: entry.comment.slice(0, 120),
        url: `/app/assignments/${assignmentId}`,
      });
    }
    return this.list(user, assignmentId);
  }

  private async creatorOf(assignmentId: string): Promise<string> {
    const [row] = await this.dataSource.query(`SELECT created_by FROM assignments WHERE id = $1`, [
      assignmentId,
    ]);
    return row.created_by;
  }
}
