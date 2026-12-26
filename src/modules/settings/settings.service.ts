import { BadRequestException, Injectable } from '@nestjs/common';
import { DataSource } from 'typeorm';

import type { AuthUser } from '../../common/auth/auth-user';
import { tenantOf } from '../../common/auth/tenant-of';
import { AuditService } from '../audit/audit.service';
import type { AppearanceDto, OperationRulesDto, ReportOptionsDto, ThemeMode, UpdateOrganizationDto } from './dto';
import { loadRules, type OperationRules } from './operation-rules';
import {
  FREQUENCIES,
  loadReportOptions,
  REPORT_SECTIONS,
  REPORT_TYPES,
  type ReportOptions,
  type ReportSchedule,
} from './report-options';

function validSchedule(input: unknown): ReportSchedule {
  const { frequency, day, format, perProject } = (input ?? {}) as Partial<ReportSchedule>;
  const last = frequency === 'weekly' ? 7 : 28;
  if (
    !FREQUENCIES.includes(frequency!) ||
    !Number.isInteger(day) ||
    day! < 1 ||
    (frequency !== 'off' && frequency !== 'biweekly' && day! > last) ||
    (format !== 'PDF' && format !== 'EXCEL')
  ) {
    throw new BadRequestException('Revisa la programación de los informes');
  }
  return { frequency: frequency!, day: day!, format, perProject: perProject === true };
}

@Injectable()
export class SettingsService {
  constructor(
    private readonly dataSource: DataSource,
    private readonly audit: AuditService,
  ) {}

  async organization(tenantId: string) {
    const [row] = await this.dataSource.query(
      `SELECT t.name, t.tax_id AS "taxId", t.registry_number AS "registryNumber",
              t.contact_email AS "contactEmail", t.phone, t.address, t.city, ts.logo_url AS "logoUrl",
              p.name AS "planName", p.max_users AS "maxUsers",
              (SELECT count(*)::int FROM tenant_users tu
                WHERE tu.tenant_id = t.id AND tu.status = 'active') AS "activeUsers"
         FROM tenants t
         JOIN plans p ON p.id = t.plan_id
         LEFT JOIN tenant_settings ts ON ts.tenant_id = t.id
        WHERE t.id = $1`,
      [tenantId],
    );
    return row;
  }

  async updateOrganization(user: AuthUser, dto: UpdateOrganizationDto, ip: string | null) {
    const tenantId = tenantOf(user);
    await this.dataSource.transaction(async (tx) => {
      await tx.query(
        `UPDATE tenants
            SET name = $2, tax_id = $3, registry_number = $4, contact_email = $5, phone = $6,
                address = $7, city = $8, updated_at = now()
          WHERE id = $1`,
        [
          tenantId,
          dto.name,
          dto.taxId || null,
          dto.registryNumber || null,
          dto.contactEmail || null,
          dto.phone || null,
          dto.address || null,
          dto.city || null,
        ],
      );
      if (dto.logoUrl !== undefined) {
        await tx.query(
          `INSERT INTO tenant_settings (tenant_id, logo_url) VALUES ($1, $2)
           ON CONFLICT (tenant_id) DO UPDATE SET logo_url = excluded.logo_url`,
          [tenantId, dto.logoUrl || null],
        );
      }
      await this.audit.log(this.entry('organization.updated', user, ip), tx);
    });
    return this.organization(tenantId);
  }

  async appearance(tenantId: string): Promise<{ primaryColor: string | null; themeMode: ThemeMode }> {
    const [row] = await this.dataSource.query(
      `SELECT primary_color AS "primaryColor", COALESCE(theme_mode, 'system') AS "themeMode"
         FROM tenant_settings WHERE tenant_id = $1`,
      [tenantId],
    );
    return { primaryColor: row?.primaryColor ?? null, themeMode: row?.themeMode ?? 'system' };
  }

  async updateAppearance(user: AuthUser, dto: AppearanceDto, ip: string | null) {
    const tenantId = tenantOf(user);
    const color = dto.primaryColor?.toUpperCase() ?? null;
    await this.dataSource.transaction(async (tx) => {
      await tx.query(
        `INSERT INTO tenant_settings (tenant_id, primary_color, theme_mode) VALUES ($1, $2, $3)
         ON CONFLICT (tenant_id) DO UPDATE SET primary_color = excluded.primary_color, theme_mode = excluded.theme_mode`,
        [tenantId, color, dto.themeMode],
      );
      await this.audit.log(this.entry('appearance.updated', user, ip), tx);
    });
    return this.appearance(tenantId);
  }

  rules(tenantId: string): Promise<OperationRules> {
    return loadRules(this.dataSource, tenantId);
  }

  async updateRules(user: AuthUser, dto: OperationRulesDto, ip: string | null): Promise<OperationRules> {
    if (dto.minEvidences > dto.maxEvidences) {
      throw new BadRequestException('El mínimo de fotos no puede superar al máximo');
    }
    const tenantId = tenantOf(user);
    await this.dataSource.transaction(async (tx) => {
      await tx.query(
        `INSERT INTO tenant_settings (tenant_id, operations) VALUES ($1, $2)
         ON CONFLICT (tenant_id) DO UPDATE SET operations = excluded.operations`,
        [tenantId, JSON.stringify(dto)],
      );
      await this.audit.log({ ...this.entry('operations.updated', user, ip), metadata: { ...dto } }, tx);
    });
    return this.rules(tenantId);
  }

  reportOptions(tenantId: string): Promise<ReportOptions> {
    return loadReportOptions(this.dataSource, tenantId);
  }

  async updateReportOptions(user: AuthUser, dto: ReportOptionsDto, ip: string | null): Promise<ReportOptions> {
    // Solo se guardan secciones que existen, en el orden del informe.
    const sections = Object.fromEntries(
      REPORT_TYPES.map((type) => {
        const chosen = Array.isArray(dto.sections[type]) ? dto.sections[type] : [];
        const valid = REPORT_SECTIONS[type].filter((s) => chosen.includes(s));
        if (!valid.length) throw new BadRequestException('Cada informe necesita al menos una sección');
        return [type, valid];
      }),
    );
    const schedules = Object.fromEntries(
      REPORT_TYPES.map((type) => [type, validSchedule(dto.schedules[type])]),
    );
    const options = { ...dto, sections, schedules, signatures: dto.signatures.map((s) => s.trim()).filter(Boolean) };
    const tenantId = tenantOf(user);
    await this.dataSource.transaction(async (tx) => {
      await tx.query(
        `INSERT INTO tenant_settings (tenant_id, reports) VALUES ($1, $2)
         ON CONFLICT (tenant_id) DO UPDATE SET reports = excluded.reports`,
        [tenantId, JSON.stringify(options)],
      );
      await this.audit.log(this.entry('report_options.updated', user, ip), tx);
    });
    return this.reportOptions(tenantId);
  }

  private entry(action: string, user: AuthUser, ip: string | null) {
    const tenantId = tenantOf(user);
    return { action, actorId: user.userId, tenantId, entityType: 'tenant', entityId: tenantId, ip };
  }
}
