import type { EntityManager } from 'typeorm';

/** Reglas que cada empresa ajusta desde Configuración → Operación. */
export interface OperationRules {
  /** Fotos necesarias para completar una asignación. */
  minEvidences: number;
  /** Fotos admitidas por asignación. */
  maxEvidences: number;
  /** Error de la lectura GPS (metros) a partir del cual se rechaza. */
  maxGpsErrorM: number;
  requireLocationToStart: boolean;
  requireLocationToComplete: boolean;
  /** Completar la asignación deja resuelta la novedad que la originó. */
  autoResolveRequest: boolean;
  /** Completar la asignación aprueba sus evidencias; se revisan solo para pedir correcciones. */
  autoApproveEvidence: boolean;
}

export const DEFAULT_RULES: Readonly<OperationRules> = {
  minEvidences: 2,
  maxEvidences: 5,
  maxGpsErrorM: 500,
  requireLocationToStart: false,
  requireLocationToComplete: false,
  autoResolveRequest: true,
  autoApproveEvidence: true,
};

/** Lo que la empresa no haya cambiado conserva el valor por defecto. */
export async function loadRules(db: Pick<EntityManager, 'query'>, tenantId: string): Promise<OperationRules> {
  const [row] = await db.query(`SELECT operations FROM tenant_settings WHERE tenant_id = $1`, [tenantId]);
  return { ...DEFAULT_RULES, ...(row?.operations ?? {}) };
}
