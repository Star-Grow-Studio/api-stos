/** Estados válidos de un proyecto. Única fuente: DTOs, entidad y reglas lo importan de aquí. */
export const PROJECT_STATUSES = ['in_progress', 'completed', 'not_started', 'cancelled'] as const;
export type ProjectStatus = (typeof PROJECT_STATUSES)[number];

/** Estados que el negocio considera "requieren atención" en el resumen. */
export const ATTENTION_STATUSES: readonly ProjectStatus[] = ['not_started', 'cancelled'];

export const PROJECT_CODE_PATTERN = /^[A-Za-z0-9][A-Za-z0-9_-]{0,49}$/;
export const ISO_DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/;

/**
 * Campos por los que se puede ordenar el listado.
 * Clave pública (API) → columna SQL. Es una lista blanca: nunca se interpola
 * texto del cliente en el ORDER BY.
 */
export const PROJECT_SORT_COLUMNS = {
  createdAt: 'p.created_at',
  name: 'lower(p.name)',
  code: 'lower(p.code)',
  client: 'lower(p.client)',
  owner: 'lower(p.owner)',
  status: 'p.status',
  progress: 'p.progress',
  startDate: 'p.start_date',
  endDate: 'p.end_date',
} as const;
export type ProjectSortField = keyof typeof PROJECT_SORT_COLUMNS;
export const PROJECT_SORT_FIELDS = Object.keys(PROJECT_SORT_COLUMNS) as ProjectSortField[];
