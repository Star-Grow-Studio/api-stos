import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { DataSource } from 'typeorm';
import type { AuthUser } from '../../common/auth/auth-user';
import { tenantOf } from '../../common/auth/tenant-of';
import { AccessService } from '../access-control/access.service';
import { includes } from '../access-control/project-reach';
import { AuditService } from '../audit/audit.service';
import { defaultCategories, type PortalCategory } from './categories';
import type { PortalDto } from './dto';

export interface Portal {
  /** Puede cambiarlo quien lo consulta. */
  configurable?: boolean;
  projectId: string;
  projectName: string;
  projectCode: string;
  tenantId: string;
  /** Identifica la marca que viste el portal (`GET /tenants/:slug/config`). */
  tenantSlug: string;
  slug: string;
  isEnabled: boolean;
  isReceptionEnabled: boolean;
  categories: PortalCategory[];
  updatedAt: Date;
}

const SELECT = `
  SELECT o.project_id AS "projectId", p.name AS "projectName", p.code AS "projectCode", o.tenant_id AS "tenantId",
         t.slug AS "tenantSlug", o.slug, o.is_enabled AS "isEnabled", o.is_reception_enabled AS "isReceptionEnabled", o.categories,
         o.updated_at AS "updatedAt"
    FROM request_portals o
    JOIN projects p ON p.id = o.project_id AND p.archived_at IS NULL
    JOIN tenants t ON t.id = o.tenant_id AND t.status = 'active'`;

/** Configuración del portal de cada proyecto. Nace deshabilitado: publicarlo es una decisión explícita. */
@Injectable()
export class PortalsService {
  constructor(
    private readonly dataSource: DataSource,
    private readonly audit: AuditService,
    private readonly access: AccessService,
  ) {}

  async list(user: AuthUser): Promise<Portal[]> {
    const tenantId = tenantOf(user);
    await this.ensure(tenantId);
    // Solo los proyectos que alcanza y aquellos en los que tiene una solicitud a cargo.
    const portals: Portal[] = await this.dataSource.query(
      `${SELECT} WHERE o.tenant_id = $1 AND ($2::uuid[] IS NULL OR o.project_id = ANY($2) OR EXISTS (
         SELECT 1 FROM requests r WHERE r.project_id = o.project_id AND r.assignee_id = $3))
        ORDER BY p.name`,
      [tenantId, await this.access.reach(user, 'requests:read'), user.userId],
    );
    const configures = await this.access.reach(user, 'requests:configure-portal');
    return portals.map((portal) => ({ ...portal, configurable: includes(configures, portal.projectId) }));
  }

  async update(user: AuthUser, projectId: string, dto: PortalDto, ip: string | null): Promise<Portal> {
    const tenantId = tenantOf(user);
    await this.access.assertCanOn(user, 'requests:configure-portal', projectId);
    await this.ensure(tenantId);
    const [, count] = await this.dataSource.query(
      `UPDATE request_portals
          SET is_enabled = coalesce($3, is_enabled), is_reception_enabled = coalesce($4, is_reception_enabled),
              categories = coalesce($5::jsonb, categories), updated_at = now()
        WHERE project_id = $1 AND tenant_id = $2`,
      [projectId, tenantId, dto.isEnabled ?? null, dto.isReceptionEnabled ?? null,
       dto.categories ? JSON.stringify(dto.categories) : null],
    );
    if (!count) throw new NotFoundException('Proyecto no encontrado');
    await this.audit.log({
      action: 'request_portal.updated', actorId: user.userId, tenantId, entityType: 'project', entityId: projectId, ip,
      metadata: { isEnabled: dto.isEnabled, isReceptionEnabled: dto.isReceptionEnabled },
    });
    const [portal] = await this.dataSource.query(`${SELECT} WHERE o.project_id = $1`, [projectId]);
    return portal;
  }

  /** Portal publicado. Uno deshabilitado responde igual que uno inexistente. */
  async published(slug: string): Promise<Portal> {
    const [portal] = await this.dataSource.query(`${SELECT} WHERE o.slug = $1 AND o.is_enabled`, [slug]);
    if (!portal) throw new NotFoundException('Portal no disponible');
    return portal;
  }

  async receiving(slug: string, category: string): Promise<Portal> {
    const portal = await this.published(slug);
    if (!portal.isReceptionEnabled) {
      throw new BadRequestException('La recepción de solicitudes de este proyecto está en pausa');
    }
    if (!portal.categories.some((c) => c.id === category && c.isEnabled)) {
      throw new BadRequestException('La categoría no está disponible en este proyecto');
    }
    return portal;
  }

  /** Crea el portal de los proyectos que aún no lo tienen; la dirección incluye un sufijo único. */
  private async ensure(tenantId: string): Promise<void> {
    await this.dataSource.query(
      `INSERT INTO request_portals (project_id, tenant_id, slug, categories)
       SELECT p.id, p.tenant_id,
              left(trim(BOTH '-' FROM regexp_replace(
                translate(lower(p.name), 'áéíóúüñ', 'aeiouun'), '[^a-z0-9]+', '-', 'g')), 80)
              || '-' || substr(p.id::text, 1, 8),
              $2::jsonb
         FROM projects p
        WHERE p.tenant_id = $1 AND p.archived_at IS NULL
       ON CONFLICT (project_id) DO NOTHING`,
      [tenantId, JSON.stringify(defaultCategories())],
    );
  }
}
