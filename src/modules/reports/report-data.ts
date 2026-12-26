import { TAKEN_AT } from '../files/files.types';
import type { DataSource } from 'typeorm';

import { TIME_ZONE } from '../assignments/today';
import type { ReportOptions, ReportType } from '../settings/report-options';

export interface ReportMetrics {
  assignmentsTotal: number;
  assignmentsCompleted: number;
  evidencesCaptured: number;
  nonCompliancesOpen: number;
  nonCompliancesResolved: number;
  complianceRate: number;
}

export interface ReportTable {
  title: string;
  columns: string[];
  rows: string[][];
}

export interface EvidenceGroup {
  title: string;
  subtitle: string;
  photoIds: string[];
}

/** Lo que quedó consignado al generar el informe: volver a descargarlo da lo mismo. */
export interface ReportSnapshot {
  company: string;
  logo: string | null;
  projectName: string;
  authorName: string;
  typeLabel: string;
  options: Pick<ReportOptions, 'header' | 'footer' | 'signatures'>;
  metrics: ReportMetrics;
  showSummary: boolean;
  tables: ReportTable[];
  evidences: EvidenceGroup[] | null;
}

export const TYPE_LABELS: Record<ReportType, string> = {
  weekly_progress: 'Avance Semanal del Proyecto',
  monthly_executive: 'Ejecutivo Mensual',
  quality_audit: 'Auditoría y No Conformidades',
  evidence_summary: 'Dossier de Evidencias',
};

/** Tope de fotos por informe, para que el archivo siga siendo manejable. */
const MAX_PHOTOS = 200;

const STATUS: Record<string, string> = { pending: 'Pendiente', in_progress: 'En ejecución', completed: 'Completada' };
const REQUEST_STATUS: Record<string, string> = {
  RECEIVED: 'Recibida',
  IN_REVIEW: 'En revisión',
  ASSIGNED: 'Asignada',
  IN_PROGRESS: 'En proceso',
  WAITING_REQUESTER: 'Esperando al solicitante',
  RESOLVED: 'Resuelta',
  CLOSED: 'Cerrada',
  REJECTED: 'Rechazada',
};

const day = (column: string) => `to_char((${column}) AT TIME ZONE '${TIME_ZONE}', 'YYYY-MM-DD')`;
const within = (column: string) => `((${column}) AT TIME ZONE '${TIME_ZONE}')::date BETWEEN $3 AND $4`;
const CODE = `'A-' || to_char(a.number, 'FM999999000')`;
const person = (alias: string) => `trim(concat(${alias}.first_name, ' ', ${alias}.last_name))`;
/** Proyectos vigentes de la empresa, o solo el elegido ($1 empresa, $2 proyecto). */
const PROJECT = `JOIN projects p ON p.id = a.project_id AND p.archived_at IS NULL AND ($2::uuid IS NULL OR p.id = $2)`;
/** Labores del periodo: vencen en él o se completaron en él. */
const IN_PERIOD = `a.tenant_id = $1 AND a.status <> 'cancelled'
  AND (a.due_date BETWEEN $3 AND $4 OR ${within('a.completed_at')})`;

type Row = Record<string, string>;

export interface SnapshotInput {
  tenantId: string;
  projectId: string | null;
  type: ReportType;
  periodStart: string;
  periodEnd: string;
  authorId: string;
}

export async function buildSnapshot(db: DataSource, input: SnapshotInput, options: ReportOptions): Promise<ReportSnapshot> {
  const { tenantId, projectId, type, periodStart, periodEnd, authorId } = input;
  const params = [tenantId, projectId, periodStart, periodEnd];
  const sections = options.sections[type];
  const query = (sql: string): Promise<Row[]> => db.query(sql, params);

  const [head] = await db.query(
    `SELECT t.name AS company, ts.logo_url AS logo,
            (SELECT ${person('u')} FROM users u WHERE u.id = $2) AS author,
            (SELECT name FROM projects WHERE id = $3 AND tenant_id = $1) AS project
       FROM tenants t LEFT JOIN tenant_settings ts ON ts.tenant_id = t.id WHERE t.id = $1`,
    [tenantId, authorId, projectId],
  );

  const assignments = await query(
    `SELECT ${CODE} AS code, a.title, a.status, to_char(a.due_date, 'YYYY-MM-DD') AS due, p.name AS project,
            coalesce(pa.name, ar.name, 'Sin área') AS area, ${person('u')} AS assignee
       FROM assignments a ${PROJECT}
       JOIN users u ON u.id = a.assignee_id
       LEFT JOIN areas ar ON ar.id = a.area_id
       LEFT JOIN areas pa ON pa.id = ar.parent_id
      WHERE ${IN_PERIOD} ORDER BY p.name, a.number`,
  );
  const nonCompliances = await query(
    `SELECT ${CODE} AS code, n.title, n.severity, ${day('n.detected_at')} AS detected,
            ${day('n.resolved_at')} AS resolved, coalesce(n.corrective_action, '') AS action
       FROM assignment_non_compliances n
       JOIN assignments a ON a.id = n.assignment_id AND a.tenant_id = $1 ${PROJECT}
      WHERE ${within('n.detected_at')} ORDER BY n.detected_at`,
  );
  const [counted] = await db.query(
    `SELECT count(*)::int AS photos FROM files f
       JOIN assignments a ON a.id = f.entity_id AND a.tenant_id = f.tenant_id ${PROJECT}
      WHERE f.tenant_id = $1 AND f.entity_type = 'assignment' AND f.collection = 'evidences'
        AND ${within(TAKEN_AT)}`,
    params,
  );

  const completed = assignments.filter((a) => a.status === 'completed').length;
  const resolved = nonCompliances.filter((n) => n.resolved).length;
  const metrics: ReportMetrics = {
    assignmentsTotal: assignments.length,
    assignmentsCompleted: completed,
    evidencesCaptured: counted.photos,
    nonCompliancesOpen: nonCompliances.length - resolved,
    nonCompliancesResolved: resolved,
    complianceRate: assignments.length ? Math.round((completed / assignments.length) * 100) : 0,
  };

  const progressBy = (title: string, label: string, keyOf: (a: Row) => string): ReportTable => ({
    title,
    columns: [label, 'Asignaciones', 'Completadas', 'Avance'],
    rows: [...new Set(assignments.map(keyOf))].map((name) => {
      const own = assignments.filter((a) => keyOf(a) === name);
      const done = own.filter((a) => a.status === 'completed').length;
      return [name, String(own.length), String(done), `${Math.round((done / own.length) * 100)}%`];
    }),
  });

  const builders: Record<string, () => Promise<ReportTable> | ReportTable> = {
    projects: () => progressBy('Avance por proyecto', 'Proyecto', (a) => a.project!),
    areas: () => progressBy('Avance por frente de trabajo', 'Frente', (a) => `${a.project} · ${a.area}`),
    assignments: () => ({
      title: 'Asignaciones del periodo',
      columns: ['Código', 'Asignación', 'Responsable', 'Fecha límite', 'Estado'],
      rows: assignments.map((a) => [a.code!, a.title!, a.assignee!, a.due!, STATUS[a.status!] ?? a.status!]),
    }),
    nonCompliances: () => ({
      title: 'No conformidades',
      columns: ['Asignación', 'Hallazgo', 'Severidad', 'Detectado', 'Resuelto', 'Acción correctiva'],
      rows: nonCompliances.map((n) => [n.code!, n.title!, n.severity!, n.detected!, n.resolved || 'Abierto', n.action!]),
    }),
    requests: async () => ({
      title: 'Novedades reportadas',
      columns: ['Código', 'Lugar', 'Descripción', 'Fecha', 'Estado'],
      rows: (
        await query(
          `SELECT r.code, r.space_location AS location, r.description, r.status, ${day('r.created_at')} AS created
             FROM requests r
             JOIN projects p ON p.id = r.project_id AND p.archived_at IS NULL AND ($2::uuid IS NULL OR p.id = $2)
            WHERE r.tenant_id = $1 AND ${within('r.created_at')} ORDER BY r.created_at`,
        )
      ).map((r) => [r.code!, r.location!, r.description!, r.created!, REQUEST_STATUS[r.status!] ?? r.status!]),
    }),
    corrections: async () => ({
      title: 'Correcciones solicitadas sobre evidencias',
      columns: ['Asignación', 'Título', 'Motivo', 'Fecha', 'Solicitó'],
      rows: (
        await query(
          `SELECT ${CODE} AS code, a.title, e.note, ${day('e.reviewed_at')} AS reviewed, ${person('u')} AS reviewer
             FROM evidence_reviews e
             JOIN assignments a ON a.id = e.assignment_id AND a.tenant_id = $1 ${PROJECT}
             JOIN users u ON u.id = e.reviewed_by
            WHERE e.status = 'rejected' AND ${within('e.reviewed_at')} ORDER BY e.reviewed_at`,
        )
      ).map((r) => [r.code!, r.title!, r.note ?? '', r.reviewed!, r.reviewer!]),
    }),
  };

  const tables: ReportTable[] = [];
  for (const section of sections) {
    const build = builders[section];
    if (build) tables.push(await build());
  }

  let evidences: EvidenceGroup[] | null = null;
  if (sections.includes('evidences')) {
    const approved = options.onlyApprovedEvidence
      ? `AND EXISTS (SELECT 1 FROM evidence_reviews e WHERE e.assignment_id = a.id AND e.status = 'approved'
                      AND e.reviewed_at >= f.created_at)`
      : '';
    const rows = await query(
      `SELECT f.id, ${CODE} AS code, a.title, p.name AS project, ${person('u')} AS assignee,
              ${day(TAKEN_AT)} AS date
         FROM files f
         JOIN assignments a ON a.id = f.entity_id AND a.tenant_id = f.tenant_id ${PROJECT}
         JOIN users u ON u.id = a.assignee_id
        WHERE f.tenant_id = $1 AND f.entity_type = 'assignment' AND f.collection = 'evidences'
          AND ${within(TAKEN_AT)} ${approved}
        ORDER BY a.number, f.created_at`,
    );
    const groups = new Map<string, EvidenceGroup>();
    let total = 0;
    for (const row of rows) {
      const group = groups.get(row.code!) ?? {
        title: `${row.code} · ${row.title}`,
        subtitle: `${row.project} · ${row.assignee} · ${row.date}`,
        photoIds: [],
      };
      groups.set(row.code!, group);
      if (group.photoIds.length < options.photosPerAssignment && total < MAX_PHOTOS) {
        group.photoIds.push(row.id!);
        total++;
      }
    }
    evidences = [...groups.values()];
  }

  return {
    company: head.company,
    logo: options.showLogo ? head.logo : null,
    projectName: head.project ?? 'Consolidado de proyectos',
    authorName: head.author,
    typeLabel: TYPE_LABELS[type],
    options: { header: options.header, footer: options.footer, signatures: options.signatures },
    metrics,
    showSummary: sections.includes('summary'),
    tables,
    evidences,
  };
}
