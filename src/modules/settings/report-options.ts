import type { EntityManager } from 'typeorm';

export const REPORT_TYPES = ['weekly_progress', 'monthly_executive', 'quality_audit', 'evidence_summary'] as const;
export type ReportType = (typeof REPORT_TYPES)[number];

/** Secciones que puede llevar cada informe; la empresa elige cuáles incluir. */
export const REPORT_SECTIONS: Readonly<Record<ReportType, readonly string[]>> = {
  weekly_progress: ['summary', 'areas', 'assignments', 'nonCompliances', 'evidences'],
  monthly_executive: ['summary', 'projects', 'areas', 'nonCompliances', 'requests'],
  quality_audit: ['summary', 'nonCompliances', 'requests', 'corrections'],
  evidence_summary: ['summary', 'evidences'],
};

export const FREQUENCIES = ['off', 'weekly', 'biweekly', 'monthly'] as const;

export interface ReportSchedule {
  frequency: (typeof FREQUENCIES)[number];
  /** Semanal: 1 (lunes) a 7. Mensual: día del mes, hasta 28. La quincenal no lo usa. */
  day: number;
  format: 'PDF' | 'EXCEL';
  /** Un informe por cada proyecto en curso en vez de un consolidado. */
  perProject: boolean;
}

const OFF: ReportSchedule = { frequency: 'off', day: 1, format: 'PDF', perProject: false };

/** Ajustes desde Configuración → Informes. */
export interface ReportOptions {
  /** Línea bajo el nombre de la empresa en el encabezado. */
  header: string;
  footer: string;
  showLogo: boolean;
  /** Cargos o nombres que firman al final del PDF. */
  signatures: string[];
  photosPerAssignment: number;
  onlyApprovedEvidence: boolean;
  sections: Record<ReportType, string[]>;
  /** Generación automática de cada tipo. */
  schedules: Record<ReportType, ReportSchedule>;
}

export const DEFAULT_REPORT_OPTIONS: Readonly<ReportOptions> = {
  header: 'Control operativo de proyectos',
  footer: '',
  showLogo: true,
  signatures: ['Elaboró', 'Aprobó'],
  photosPerAssignment: 4,
  onlyApprovedEvidence: false,
  sections: Object.fromEntries(REPORT_TYPES.map((t) => [t, [...REPORT_SECTIONS[t]]])) as ReportOptions['sections'],
  schedules: Object.fromEntries(REPORT_TYPES.map((t) => [t, { ...OFF }])) as ReportOptions['schedules'],
};

export async function loadReportOptions(db: Pick<EntityManager, 'query'>, tenantId: string): Promise<ReportOptions> {
  const [row] = await db.query(`SELECT reports FROM tenant_settings WHERE tenant_id = $1`, [tenantId]);
  const saved: Partial<ReportOptions> = row?.reports ?? {};
  return {
    ...DEFAULT_REPORT_OPTIONS,
    ...saved,
    sections: { ...DEFAULT_REPORT_OPTIONS.sections, ...(saved.sections ?? {}) },
    schedules: { ...DEFAULT_REPORT_OPTIONS.schedules, ...(saved.schedules ?? {}) },
  };
}
