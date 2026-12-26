import { Injectable } from '@nestjs/common';
import type { EntityManager } from 'typeorm';
import { RequestEvents, type RequestEvent } from './request-events.service';

/** Texto que también ve el solicitante: no menciona datos internos de la asignación. */
const RESOLVED_NOTE = 'La novedad fue atendida por el equipo de operaciones.';
const REOPENED_NOTE = 'La atención de la novedad se reanudó.';

/**
 * Mantiene la novedad al día con la asignación que la atiende. Corre dentro de la transacción
 * de la asignación; el aviso en vivo se publica después de confirmarla.
 */
@Injectable()
export class RequestLink {
  constructor(private readonly events: RequestEvents) {}

  /** Asignación completada: la novedad queda resuelta, salvo que ya estuviera cerrada. */
  async resolve(tx: EntityManager, assignmentId: string, userId: string): Promise<RequestEvent | null> {
    const [rows] = await tx.query(
      `UPDATE requests
          SET status = 'RESOLVED', resolved_at = now(), updated_at = now(),
              resolution_description = coalesce(resolution_description, $2)
        WHERE assignment_id = $1 AND status NOT IN ('RESOLVED', 'CLOSED', 'REJECTED')
        RETURNING id, tenant_id AS "tenantId", assignee_id AS "assigneeId"`,
      [assignmentId, RESOLVED_NOTE],
    );
    return this.record(tx, rows[0], userId, RESOLVED_NOTE, { newStatus: 'RESOLVED', automatic: true });
  }

  /** Asignación reabierta: solo se revierte una resolución que haya puesto la propia asignación. */
  async reopen(tx: EntityManager, assignmentId: string, userId: string): Promise<RequestEvent | null> {
    const [rows] = await tx.query(
      `UPDATE requests r
          SET status = 'IN_PROGRESS', resolved_at = NULL, resolution_description = NULL, updated_at = now()
        WHERE r.assignment_id = $1 AND r.status = 'RESOLVED'
          AND (SELECT a.metadata->>'automatic' FROM request_activities a
                WHERE a.request_id = r.id AND a.type = 'status_change'
                ORDER BY a.created_at DESC LIMIT 1) = 'true'
        RETURNING r.id, r.tenant_id AS "tenantId", r.assignee_id AS "assigneeId"`,
      [assignmentId],
    );
    return this.record(tx, rows[0], userId, REOPENED_NOTE, { newStatus: 'IN_PROGRESS' });
  }

  /** Respuesta a una observación del solicitante; `null` si `observationId` no es una de ellas. */
  async answer(
    tx: EntityManager,
    assignmentId: string,
    observationId: string,
    userId: string,
    content: string,
    /** Identificador y momento de una respuesta escrita sin conexión. */
    origin: { id: string | null; at: Date },
  ): Promise<RequestEvent | null> {
    const [rows] = await tx.query(
      `UPDATE requests r SET updated_at = now()
         FROM request_activities o
        WHERE o.id = $2 AND o.request_id = r.id AND o.type = 'client_observation' AND r.assignment_id = $1
        RETURNING r.id, r.tenant_id AS "tenantId", r.assignee_id AS "assigneeId"`,
      [assignmentId, observationId],
    );
    return this.record(tx, rows[0], userId, content, { observationId }, 'public_response', origin);
  }

  publish(event: RequestEvent | null): void {
    if (event) this.events.publish(event);
  }

  private async record(
    tx: EntityManager,
    request: { id: string; tenantId: string; assigneeId: string | null } | undefined,
    userId: string,
    content: string,
    metadata: Record<string, unknown>,
    type: 'status_change' | 'public_response' = 'status_change',
    origin?: { id: string | null; at: Date },
  ): Promise<RequestEvent | null> {
    if (!request) return null;
    await tx.query(
      `INSERT INTO request_activities (id, request_id, type, author_id, content, metadata, created_at)
       VALUES (coalesce($6::uuid, gen_random_uuid()), $1, $5, $2, $3, $4, coalesce($7, clock_timestamp()))`,
      [request.id, userId, content, JSON.stringify(metadata), type, origin?.id ?? null, origin?.at ?? null],
    );
    return { tenantId: request.tenantId, requestId: request.id, userIds: [request.assigneeId], isPublic: true };
  }
}
