import { BadRequestException } from '@nestjs/common';
import { ISO_DATE_PATTERN } from './constants/project.constants';
import type { ProjectChanges, ProjectFields, ProjectView } from './projects.types';

const FIELD_KEYS: readonly (keyof ProjectFields)[] = [
  'code',
  'name',
  'client',
  'owner',
  'ownerEmail',
  'status',
  'progress',
  'startDate',
  'endDate',
  'description',
];

/** `true` si es una fecha real del calendario con formato `YYYY-MM-DD`. */
export function isValidIsoDate(value: string): boolean {
  if (!ISO_DATE_PATTERN.test(value)) return false;
  const date = new Date(`${value}T00:00:00.000Z`);
  return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === value;
}

/** Valida ambas fechas y que el fin no sea anterior al inicio. Las ISO se comparan como texto. */
export function assertDateRange(startDate: string, endDate: string): void {
  if (!isValidIsoDate(startDate) || !isValidIsoDate(endDate)) {
    throw new BadRequestException('Las fechas deben tener formato YYYY-MM-DD y ser válidas');
  }
  if (endDate < startDate) {
    throw new BadRequestException('La fecha de fin no puede ser anterior a la fecha de inicio');
  }
}

/**
 * Avance que queda guardado: un número si es manual, `null` si es automático. Un formulario anterior
 * a este cambio reenvía el avance que muestra; mientras coincida con el calculado, no lo fija.
 */
export function nextProgress(
  current: Pick<ProjectView, 'progress' | 'progressManual'>,
  patch: { progress?: number | null; progressManual?: boolean },
): number | null {
  if (patch.progressManual === false || patch.progress === null) return null;
  const typed = patch.progressManual || (patch.progress !== undefined && patch.progress !== current.progress);
  return typed || current.progressManual ? (patch.progress ?? current.progress) : null;
}

/**
 * Aplica un PATCH parcial sobre el estado actual.
 * `undefined` = no tocar; `null` solo tiene sentido para `description` (la vacía).
 */
export function mergeProject(
  current: ProjectFields,
  patch: Partial<Record<keyof ProjectFields, unknown>>,
): ProjectFields {
  return {
    code: (patch.code as string | undefined) ?? current.code,
    name: (patch.name as string | undefined) ?? current.name,
    client: (patch.client as string | undefined) ?? current.client,
    owner: (patch.owner as string | undefined) ?? current.owner,
    ownerEmail:
      patch.ownerEmail === undefined ? current.ownerEmail : (patch.ownerEmail as string | null),
    status: (patch.status as ProjectFields['status'] | undefined) ?? current.status,
    progress: patch.progress === undefined ? current.progress : (patch.progress as number | null),
    startDate: (patch.startDate as string | undefined) ?? current.startDate,
    endDate: (patch.endDate as string | undefined) ?? current.endDate,
    description:
      patch.description === undefined ? current.description : (patch.description as string | null),
  };
}

/** Diferencias campo a campo entre dos estados; vacío si no cambió nada. */
export function diffProject(current: ProjectFields, next: ProjectFields): ProjectChanges {
  const changes: Record<string, { from: unknown; to: unknown }> = {};
  for (const key of FIELD_KEYS) {
    if (current[key] !== next[key]) changes[key] = { from: current[key], to: next[key] };
  }
  return changes as ProjectChanges;
}
