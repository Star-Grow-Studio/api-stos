import { BadRequestException, ConflictException, createParamDecorator, ExecutionContext } from '@nestjs/common';
import { isUUID } from 'class-validator';
import type { DataSource, EntityManager } from 'typeorm';

/** Una acción de campo tal como la envía el dispositivo. */
export interface FieldOperation {
  /** Lo genera el dispositivo; `null` en clientes que no lo envían. */
  readonly id: string | null;
  /** Cuánto hace que ocurrió. Es relativo para que no importe si el reloj del dispositivo está mal. */
  readonly ageMs: number;
}

const CREATED = 'assignment.created';

export const NOW: FieldOperation = { id: null, ageMs: 0 };

/** Cabeceras `X-Operation-Id` y `X-Operation-Age` (ms). */
export const Operation = createParamDecorator((_: unknown, ctx: ExecutionContext): FieldOperation => {
  const { headers } = ctx.switchToHttp().getRequest<{ headers: Record<string, string | undefined> }>();
  const id = headers['x-operation-id'] ?? null;
  const ageMs = Number(headers['x-operation-age'] ?? 0);
  if (id !== null && !isUUID(id)) throw new BadRequestException('X-Operation-Id debe ser un UUID');
  if (!Number.isSafeInteger(ageMs) || ageMs < 0) throw new BadRequestException('X-Operation-Age no es válido');
  return { id, ageMs };
});

/** `true` si ya se aplicó: el dispositivo la repite porque no recibió la respuesta. */
export async function alreadyApplied(
  db: DataSource | EntityManager,
  userId: string,
  assignmentId: string,
  { id }: FieldOperation,
): Promise<boolean> {
  if (!id) return false;
  const [row] = await db.query(
    `SELECT assignment_id AS "assignmentId" FROM field_operations WHERE user_id = $1 AND id = $2`,
    [userId, id],
  );
  if (row && row.assignmentId !== assignmentId) throw new ConflictException('El identificador ya se usó en otra asignación');
  return !!row;
}

/** La asignación que ya se creó con este identificador, si el dispositivo repite el envío. */
export async function alreadyCreated(
  db: DataSource | EntityManager,
  userId: string,
  { id }: FieldOperation,
): Promise<string | null> {
  if (!id) return null;
  const [row] = await db.query(
    `SELECT assignment_id AS "assignmentId", action FROM field_operations WHERE user_id = $1 AND id = $2`,
    [userId, id],
  );
  if (row && row.action !== CREATED) throw new ConflictException('El identificador ya se usó en otra acción');
  return row?.assignmentId ?? null;
}

/**
 * Anota la creación. `created_at` sigue siendo cuándo llegó, que es desde cuándo existe para el
 * colaborador; aquí queda cuándo se creó en el dispositivo.
 */
export async function recordCreation(
  tx: EntityManager,
  userId: string,
  assignmentId: string,
  { id, ageMs }: FieldOperation,
): Promise<Date> {
  const [{ at }] = await tx.query(`SELECT now() - $1::float8 * interval '1 millisecond' AS at`, [ageMs]);
  if (id) {
    await tx.query(
      `INSERT INTO field_operations (user_id, id, assignment_id, action, performed_at) VALUES ($1, $2, $3, $4, $5)`,
      [userId, id, assignmentId, CREATED, at],
    );
  }
  return at as Date;
}

/** Se lanza al repetirse una acción en paralelo: deshace la transacción sin ser un fallo. */
export class RepeatedOperation extends Error {}

/**
 * Anota la acción dentro de su transacción y devuelve cuándo ocurrió. Si otra petición con el mismo
 * identificador va en curso, espera a que termine.
 *
 * El momento nunca es futuro ni anterior a la asignación; con `afterStart`, tampoco al inicio o a
 * la última reapertura.
 */
export async function applyOnce(
  tx: EntityManager,
  userId: string,
  assignmentId: string,
  action: string,
  { id, ageMs }: FieldOperation,
  afterStart = false,
): Promise<Date> {
  const [{ at }] = await tx.query(
    `SELECT greatest(now() - $2::float8 * interval '1 millisecond', a.created_at,
                     CASE WHEN $3::boolean THEN a.started_at END,
                     CASE WHEN $3::boolean THEN (SELECT max(r.created_at) FROM assignment_reopenings r
                                                  WHERE r.assignment_id = a.id) END) AS at
       FROM assignments a WHERE a.id = $1`,
    [assignmentId, ageMs, afterStart],
  );
  if (id) {
    const rows = await tx.query(
      `INSERT INTO field_operations (user_id, id, assignment_id, action, performed_at)
       VALUES ($1, $2, $3, $4, $5) ON CONFLICT DO NOTHING RETURNING id`,
      [userId, id, assignmentId, action, at],
    );
    if (!rows.length) throw new RepeatedOperation();
  }
  return at as Date;
}
