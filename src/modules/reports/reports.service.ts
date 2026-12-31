import { BadRequestException, ForbiddenException, Injectable, Logger, NotFoundException, type OnModuleInit } from '@nestjs/common';
import { DataSource } from 'typeorm';

import type { AuthUser } from '../../common/auth/auth-user';
import { tenantOf } from '../../common/auth/tenant-of';
import { AccessService } from '../access-control/access.service';
import { visibleReportsSql } from '../access-control/groups.sql';
import { gives, includes, reachOf } from '../access-control/project-reach';
import { AuditService } from '../audit/audit.service';
import { FilesService } from '../files/files.service';
import { loadReportOptions, type ReportType } from '../settings/report-options';
import type { GenerateReportDto } from './dto';
import { renderExcel, renderPdf, type PhotoLoader, type ReportHeading } from './render';
import { buildSnapshot, TYPE_LABELS, type ReportSnapshot } from './report-data';

type Format = 'PDF' | 'EXCEL';

interface ReportRow {
  id: string;
  projectId: string | null;
  projectName: string | null;
  title: string;
  type: ReportType;
  format: Format;
  periodStart: string;
  periodEnd: string;
  status: string;
  data: ReportSnapshot | null;
  fileSizeBytes: number;
  downloadCount: number;
  createdBy: string;
  authorName: string;
  createdAt: Date;
  scheduled: boolean;
}

const SELECT = `
  SELECT r.id, r.project_id AS "projectId", p.name AS "projectName", r.title, r.type, r.format,
         to_char(r.period_start, 'YYYY-MM-DD') AS "periodStart", to_char(r.period_end, 'YYYY-MM-DD') AS "periodEnd",
         r.status, r.data, r.file_size AS "fileSizeBytes", r.download_count AS "downloadCount",
         r.created_by AS "createdBy", trim(concat(u.first_name, ' ', u.last_name)) AS "authorName",
         r.created_at AS "createdAt", r.scheduled
    FROM reports r
    JOIN users u ON u.id = r.created_by
    LEFT JOIN projects p ON p.id = r.project_id
   WHERE r.tenant_id = $1`;

/**
 * Informes con los datos del momento en que se generan. Quien puede exportar ve todos;
 * quien solo consulta, los de sus proyectos.
 */
@Injectable()
export class ReportsService implements OnModuleInit {
  private readonly logger = new Logger(ReportsService.name);

  constructor(
    private readonly dataSource: DataSource,
    private readonly access: AccessService,
    private readonly audit: AuditService,
    private readonly files: FilesService,
  ) {}

  /** Lo que quedó a medias por un reinicio no va a terminar solo. */
  async onModuleInit(): Promise<void> {
    await this.dataSource.query(`UPDATE reports SET status = 'error' WHERE status = 'generating'`);
  }

  async list(user: AuthUser) {
    return (await this.query(user)).map((row) => this.view(row));
  }

  /** Responde de una vez; los datos se consolidan en segundo plano. */
  async generate(user: AuthUser, dto: GenerateReportDto, ip: string | null) {
    const tenantId = tenantOf(user);
    if (dto.periodStart > dto.periodEnd) {
      throw new BadRequestException('La fecha de inicio no puede ser posterior a la fecha de fin');
    }
    await this.assertCan(user, 'reports:export', dto.projectId ?? null);
    let projectName = 'Consolidado de proyectos';
    if (dto.projectId) {
      const [project] = await this.dataSource.query(
        `SELECT name FROM projects WHERE id = $1 AND tenant_id = $2 AND archived_at IS NULL`,
        [dto.projectId, tenantId],
      );
      if (!project) throw new NotFoundException('Proyecto no encontrado');
      projectName = project.name;
    }
    const title = dto.title || `${TYPE_LABELS[dto.type]} - ${projectName}`.slice(0, 200);
    const [{ id }] = await this.dataSource.query(
      `INSERT INTO reports (tenant_id, project_id, title, type, format, period_start, period_end, created_by)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8) RETURNING id`,
      [tenantId, dto.projectId ?? null, title, dto.type, dto.format, dto.periodStart, dto.periodEnd, user.userId],
    );
    await this.audit.log(this.entry('report.generated', user, id, ip));
    void this.build(tenantId, id, user.userId, dto, title);
    return this.view(await this.find(user, id));
  }

  /** Genera un informe programado y espera a que termine. Devuelve su título si quedó listo. */
  async createScheduled(
    tenantId: string,
    authorId: string,
    input: { type: ReportType; projectId: string | null; periodStart: string; periodEnd: string; format: Format },
  ): Promise<string | null> {
    let projectName = 'Consolidado de proyectos';
    if (input.projectId) {
      const [project] = await this.dataSource.query(`SELECT name FROM projects WHERE id = $1`, [input.projectId]);
      projectName = project.name;
    }
    const title = `${TYPE_LABELS[input.type]} - ${projectName}`.slice(0, 200);
    const [{ id }] = await this.dataSource.query(
      `INSERT INTO reports (tenant_id, project_id, title, type, format, period_start, period_end, created_by, scheduled)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, true) RETURNING id`,
      [tenantId, input.projectId, title, input.type, input.format, input.periodStart, input.periodEnd, authorId],
    );
    const ready = await this.build(tenantId, id, authorId, { ...input, projectId: input.projectId ?? undefined }, title);
    return ready ? title : null;
  }

  async download(user: AuthUser, id: string, format: Format, ip: string | null) {
    const report = await this.find(user, id);
    if (report.status !== 'ready' || !report.data) throw new BadRequestException('El informe aún no está disponible');
    const data = await this.render(tenantOf(user), report.data, report, format);
    await this.dataSource.query(`UPDATE reports SET download_count = download_count + 1 WHERE id = $1`, [id]);
    await this.audit.log(this.entry('report.downloaded', user, id, ip));
    const name = report.title.replace(/[^\p{L}\p{N}]+/gu, '_').slice(0, 80) || 'informe';
    return { data, fileName: `${name}.${format === 'PDF' ? 'pdf' : 'xlsx'}` };
  }

  async remove(user: AuthUser, id: string, ip: string | null): Promise<void> {
    await this.assertCan(user, 'reports:delete', (await this.find(user, id)).projectId);
    await this.dataSource.query(`DELETE FROM reports WHERE id = $1`, [id]);
    await this.audit.log(this.entry('report.deleted', user, id, ip));
  }

  private async build(
    tenantId: string,
    id: string,
    authorId: string,
    dto: GenerateReportDto,
    title: string,
  ): Promise<boolean> {
    try {
      const options = await loadReportOptions(this.dataSource, tenantId);
      const data = await buildSnapshot(
        this.dataSource,
        { ...dto, tenantId, projectId: dto.projectId ?? null, authorId },
        options,
      );
      const file = await this.render(tenantId, data, { ...dto, title }, dto.format);
      await this.dataSource.query(`UPDATE reports SET status = 'ready', data = $2, file_size = $3 WHERE id = $1`, [
        id,
        JSON.stringify(data),
        file.length,
      ]);
      return true;
    } catch (error) {
      this.logger.error(`No se pudo generar el informe ${id}`, (error as Error).stack);
      await this.dataSource.query(`UPDATE reports SET status = 'error' WHERE id = $1`, [id]);
      return false;
    }
  }

  private render(tenantId: string, data: ReportSnapshot, heading: ReportHeading, format: Format): Promise<Buffer> {
    if (format === 'EXCEL') return renderExcel(data, heading);
    const photo: PhotoLoader = async (fileId) => {
      const [own] = await this.dataSource.query(`SELECT 1 FROM files WHERE id = $1 AND tenant_id = $2`, [
        fileId,
        tenantId,
      ]);
      if (!own) return null;
      try {
        const file = await this.files.open(fileId);
        return file.mimeType === 'image/webp' ? null : file.data;
      } catch {
        return null;
      }
    };
    return renderPdf(data, heading, photo);
  }

  /** El consolidado reúne todos los proyectos: es de quien los alcanza todos. */
  private async assertCan(user: AuthUser, permission: 'reports:export' | 'reports:delete', projectId: string | null): Promise<void> {
    if (!includes(await this.access.reach(user, permission), projectId)) {
      throw new ForbiddenException(
        projectId
          ? 'Tu grupo no te permite gestionar informes de este proyecto'
          : 'El consolidado incluye todos los proyectos. Elige uno de los tuyos.',
      );
    }
  }

  private async query(user: AuthUser, id?: string): Promise<ReportRow[]> {
    const grants = await this.access.grants(user);
    const reach = (code: string) => reachOf(grants, (g) => gives(g, code));
    const params: unknown[] = [tenantOf(user), reach('reports:export'), reach('reports:read')];
    let where = ` AND ${visibleReportsSql('$2', '$3')}`;
    if (id) where += ` AND r.id = $${params.push(id)}`;
    return this.dataSource.query(`${SELECT}${where} ORDER BY r.created_at DESC LIMIT 200`, params);
  }

  private async find(user: AuthUser, id: string): Promise<ReportRow> {
    const [row] = await this.query(user, id);
    if (!row) throw new NotFoundException('Informe no encontrado');
    return row;
  }

  private view({ data, projectName, ...row }: ReportRow) {
    return {
      ...row,
      projectName: projectName ?? 'Consolidado de proyectos',
      authorName: row.scheduled ? 'Automático' : row.authorName,
      companyName: data?.company ?? '',
      header: data?.options.header ?? '',
      summaryMetrics: data?.metrics ?? null,
    };
  }

  private entry(action: string, user: AuthUser, id: string, ip: string | null) {
    return { action, actorId: user.userId, tenantId: tenantOf(user), entityType: 'report', entityId: id, ip };
  }
}
