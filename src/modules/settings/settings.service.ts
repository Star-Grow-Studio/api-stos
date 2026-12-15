import { BadRequestException, Injectable } from '@nestjs/common';
import { DataSource } from 'typeorm';

import type { AuthUser } from '../../common/auth/auth-user';
import { tenantOf } from '../../common/auth/tenant-of';
import { AuditService } from '../audit/audit.service';
import type { OperationRulesDto, UpdateOrganizationDto } from './dto';
import { loadRules, type OperationRules } from './operation-rules';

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

  private entry(action: string, user: AuthUser, ip: string | null) {
    const tenantId = tenantOf(user);
    return { action, actorId: user.userId, tenantId, entityType: 'tenant', entityId: tenantId, ip };
  }
}
