import type { ProjectStatus } from './constants/project.constants';

/** Proyecto tal como lo expone la API. Las fechas son `YYYY-MM-DD` (sin zona horaria). */
export interface ProjectView {
  id: string;
  code: string;
  name: string;
  client: string;
  owner: string;
  ownerEmail: string | null;
  status: ProjectStatus;
  /** El escrito a mano o, si no hay, el calculado. */
  progress: number;
  progressManual: boolean;
  /** Calculado con el trabajo hecho: actividades y asignaciones, sin las canceladas. */
  progressAuto: number;
  workDone: number;
  workTotal: number;
  startDate: string;
  endDate: string;
  description: string | null;
  createdAt: Date;
  updatedAt: Date;
  /** Tareas del proyecto (no incluye asignaciones). */
  tasksTotal: number;
}

/** Campos de negocio editables (lo que se audita al cambiar). */
export type ProjectFields = Pick<
  ProjectView,
  | 'code'
  | 'name'
  | 'client'
  | 'owner'
  | 'ownerEmail'
  | 'status'
  | 'startDate'
  | 'endDate'
  | 'description'
> & {
  /** `null` = automático. */
  progress: number | null;
};

export type ProjectChanges = Partial<{
  [K in keyof ProjectFields]: { from: ProjectFields[K]; to: ProjectFields[K] };
}>;

export interface Page<T> {
  items: T[];
  total: number;
  limit: number;
  offset: number;
}

export interface ProjectsSummary {
  total: number;
  completed: number;
  completedPercentage: number;
  /** Proyectos abiertos con trabajo vencido. */
  attention: number;
  byStatus: Record<ProjectStatus, number>;
}

export interface ProjectsFacets {
  clients: string[];
  owners: string[];
}
