import { groupNamesSql } from '../access-control/groups.sql';
import { ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { DataSource, EntityManager } from 'typeorm';
import type { AuthUser } from '../../common/auth/auth-user';
import { tenantOf } from '../../common/auth/tenant-of';
import { AccessService } from '../access-control/access.service';
import { AuditService } from '../audit/audit.service';
import { FilesService } from '../files/files.service';
import { observationPhotos, type ObservationPhoto } from '../requests/observations';
import type { RequestEvent } from '../requests/request-events.service';
import { RequestLink } from '../requests/request-link.service';
import { AssignmentEvents } from './assignment-events.service';
import { AssignmentsService } from './assignments.service';
import { NOW, RepeatedOperation, alreadyApplied, applyOnce, type FieldOperation } from './field-operation';
import { PushService } from './push.service';

export interface FeedbackReply {
  id: string;
  comment: string;
  createdAt: string;
  authorName: string;
  authorRole: string | null;
}

export interface FeedbackPost extends FeedbackReply {
  /** `cliente`: la escribió el solicitante desde el portal, y lo que se le responde también lo ve. */
  category: string;
  /** Correo o teléfono del solicitante; solo en las de `cliente`. */
  authorContact?: string | null;
  photos?: ObservationPhoto[];
  replies: FeedbackReply[];
}

/**
 * Bitácora de la asignación. La lee quien puede verla; publican y responden el asignado y
 * quienes pueden crear asignaciones. No se edita ni se borra. Si nació de una novedad, reúne
 * también lo que el solicitante observa desde el portal.
 */
/** Basta uno para comentar en una asignación ajena. */
const MANAGES = ['assignments:create', 'assignments:edit', 'assignments:reopen', 'assignments:cancel'];

@Injectable()
export class AssignmentFeedbackService {
  constructor(
    private readonly dataSource: DataSource,
    private readonly assignments: AssignmentsService,
    private readonly access: AccessService,
    private readonly audit: AuditService,
    private readonly events: AssignmentEvents,
    private readonly push: PushService,
    private readonly files: FilesService,
    private readonly requestLink: RequestLink,
  ) {}

  /** Publicaciones, las más recientes primero, con sus respuestas en orden. */
  async list(user: AuthUser, assignmentId: string): Promise<FeedbackPost[]> {
    await this.assignments.get(user, assignmentId);
    const rows: (FeedbackPost & { parentId: string | null })[] = await this.dataSource.query(
      `SELECT f.id, f.parent_id AS "parentId", f.category, f.comment, f.created_at AS "createdAt",
              trim(concat(u.first_name, ' ', u.last_name)) AS "authorName", ${groupNamesSql('tu.id')} AS "authorRole"
         FROM assignment_feedback f
         JOIN assignments a ON a.id = f.assignment_id
         JOIN users u ON u.id = f.author_id
         LEFT JOIN tenant_users tu ON tu.tenant_id = a.tenant_id AND tu.user_id = f.author_id
        WHERE f.assignment_id = $1
        ORDER BY f.created_at`,
      [assignmentId],
    );
    const posts = rows
      .filter((row) => !row.parentId)
      .map(({ parentId: _parent, ...post }) => ({
        ...post,
        replies: rows.filter((row) => row.parentId === post.id),
      }));
    return [...posts, ...(await this.fromClient(tenantOf(user), assignmentId))].sort(
      (a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime(),
    );
  }

  /** Observaciones del solicitante, con sus fotos y lo que se le ha respondido desde aquí. */
  private async fromClient(tenantId: string, assignmentId: string): Promise<FeedbackPost[]> {
    const rows: (FeedbackPost & { requestId: string; parentId: string | null })[] = await this.dataSource.query(
      `SELECT o.id, o.request_id AS "requestId", o.metadata->>'observationId' AS "parentId", 'cliente' AS category,
              o.content AS comment, o.created_at AS "createdAt",
              CASE WHEN o.type = 'client_observation' THEN q.requester_name
                   ELSE trim(concat(u.first_name, ' ', u.last_name)) END AS "authorName",
              CASE WHEN o.type = 'client_observation' THEN coalesce(q.requester_email, q.requester_phone)
              END AS "authorContact", ${groupNamesSql('tu.id')} AS "authorRole"
         FROM requests q
         JOIN request_activities o ON o.request_id = q.id
          AND (o.type = 'client_observation'
               OR (o.type = 'public_response' AND o.metadata->>'observationId' IS NOT NULL))
         LEFT JOIN users u ON u.id = o.author_id
         LEFT JOIN tenant_users tu ON tu.tenant_id = q.tenant_id AND tu.user_id = o.author_id
        WHERE q.assignment_id = $1 AND q.tenant_id = $2
        ORDER BY o.created_at`,
      [assignmentId, tenantId],
    );
    if (!rows[0]) return [];
    const photos = await observationPhotos(this.files, tenantId, rows[0].requestId);
    const repliesTo = (postId: string): FeedbackReply[] =>
      rows
        .filter((row) => row.parentId === postId)
        .map(({ id, comment, createdAt, authorName, authorRole }) => ({ id, comment, createdAt, authorName, authorRole }));
    return rows
      .filter((row) => !row.parentId)
      .map(({ parentId: _parent, requestId: _request, ...post }) => ({
        ...post,
        photos: photos.get(post.id) ?? [],
        replies: repliesTo(post.id),
      }));
  }

  async add(
    user: AuthUser,
    assignmentId: string,
    entry: { comment: string; category?: string; parentId?: string },
    ip: string | null,
    operation: FieldOperation = NOW,
  ): Promise<FeedbackPost[]> {
    if (await alreadyApplied(this.dataSource, user.userId, assignmentId, operation)) return this.list(user, assignmentId);
    const assignment = await this.assignments.get(user, assignmentId);
    const isAssignee = assignment.assigneeId === user.userId;
    if (!isAssignee && !assignment.actions?.some((code) => MANAGES.includes(code))) {
      throw new ForbiddenException('Solo comenta el usuario asignado o quien gestiona la asignación');
    }

    const action = entry.parentId ? 'assignment.feedback_replied' : 'assignment.feedback_posted';
    const post = async (tx: EntityManager) => {
      const at = await applyOnce(tx, user.userId, assignmentId, action, operation);
      // Lo que se responde a una observación del solicitante va a la novedad: él también lo lee.
      const answered = entry.parentId
        ? await this.requestLink.answer(tx, assignmentId, entry.parentId, user.userId, entry.comment, {
            id: operation.id,
            at,
          })
        : null;
      if (entry.parentId && !answered) {
        const [parent] = await tx.query(
          `SELECT 1 FROM assignment_feedback WHERE id = $1 AND assignment_id = $2 AND parent_id IS NULL`,
          [entry.parentId, assignmentId],
        );
        if (!parent) throw new NotFoundException('Publicación no encontrada');
      }
      if (!answered) {
        await tx.query(
          `INSERT INTO assignment_feedback (id, assignment_id, parent_id, author_id, category, comment, created_at)
           VALUES (coalesce($6::uuid, gen_random_uuid()), $1, $2, $3, $4, $5, $7)`,
          [assignmentId, entry.parentId ?? null, user.userId, entry.category ?? null, entry.comment, operation.id, at],
        );
      }
      await this.audit.log(
        {
          action,
          actorId: user.userId,
          tenantId: tenantOf(user),
          entityType: 'assignment',
          entityId: assignmentId,
          ip,
        },
        tx,
      );
      return answered;
    };
    let toClient: RequestEvent | null;
    try {
      toClient = await this.dataSource.transaction(post);
    } catch (error) {
      if (error instanceof RepeatedOperation) return this.list(user, assignmentId);
      throw error;
    }
    this.requestLink.publish(toClient);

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
