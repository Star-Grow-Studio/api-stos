import {
  BadRequestException,
  ConflictException,
  Injectable,
  InternalServerErrorException,
  NotFoundException,
} from '@nestjs/common';
import { DataSource, EntityManager } from 'typeorm';
import { AuthUser } from '../../common/auth/auth-user';
import { escapeLike, isUniqueViolation, WhereBuilder } from '../../common/db-utils';
import { AccessService } from '../access-control/access.service';
import { AuditService } from '../audit/audit.service';
import { InvitationsService } from '../members/invitations.service';
import { RESERVED_SLUGS, STATUS_TRANSITIONS, TenantStatus, UUID_REGEX } from './constants';
import {
  CreateTenantDto,
  ListTenantsDto,
  TenantBrandingDto,
  TenantLimitsDto,
  TenantSettingsDto,
  UpdateTenantDto,
} from './dto';

const STATUS_ACTIONS: Record<TenantStatus, string> = {
  suspended: 'tenant.suspended',
  active: 'tenant.reactivated',
  cancelled: 'tenant.cancelled',
};

const BYTES_PER_GB = 1024 * 1024 * 1024;
const AVAILABILITY_SUGGESTION_ATTEMPTS = 5;

const DEFAULT_COLORS = {
  primary: '#6155E5',
  secondary: '#332C7C',
  accent: '#12B8CC',
  success: '#12A150',
  warning: '#D98218',
  danger: '#E23D3D',
} as const;

interface TenantRawRow {
  id: string;
  name: string;
  slug: string;
  legalName: string | null;
  contactEmail: string | null;
  sector: string;
  subdomain: string | null;
  customDomain: string | null;
  limitsOverride: Record<string, number> | null;
  featureOverrides: Record<string, boolean> | null;
  status: TenantStatus;
  createdAt: Date;
  updatedAt: Date;
  planId: string;
  planCode: string;
  planName: string;
  maxUsers: number;
  maxProjects: number;
  storageLimitBytes: string | number;
  activeUsers: number;
  locale: string;
  timezone: string;
  currency: string;
  dateFormat: string;
  logoUrl: string | null;
  faviconUrl: string | null;
  primaryColor: string | null;
  secondaryColor: string | null;
  accentColor: string | null;
  successColor: string | null;
  warningColor: string | null;
  dangerColor: string | null;
  borderRadius: string;
  themeMode: 'light' | 'dark' | 'system';
}

const TENANT_SELECT = `
  SELECT t.id, t.name, t.slug,
         t.legal_name AS "legalName",
         t.contact_email AS "contactEmail",
         t.sector,
         t.subdomain,
         t.custom_domain AS "customDomain",
         t.limits_override AS "limitsOverride",
         t.feature_overrides AS "featureOverrides",
         t.status,
         t.created_at AS "createdAt",
         t.updated_at AS "updatedAt",
         p.id AS "planId", p.code AS "planCode", p.name AS "planName",
         p.max_users AS "maxUsers", p.max_projects AS "maxProjects",
         p.storage_limit_bytes AS "storageLimitBytes",
         COALESCE(uc.active_users, 0)::int AS "activeUsers",
         COALESCE(ts.locale, 'es-CO') AS locale,
         COALESCE(ts.timezone, 'America/Bogota') AS timezone,
         COALESCE(ts.currency, 'COP') AS currency,
         COALESCE(ts.date_format, 'DD/MM/YYYY') AS "dateFormat",
         ts.logo_url AS "logoUrl",
         ts.favicon_url AS "faviconUrl",
         ts.primary_color AS "primaryColor",
         ts.secondary_color AS "secondaryColor",
         ts.accent_color AS "accentColor",
         ts.success_color AS "successColor",
         ts.warning_color AS "warningColor",
         ts.danger_color AS "dangerColor",
         COALESCE(ts.border_radius, '0.75rem') AS "borderRadius",
         COALESCE(ts.theme_mode, 'system') AS "themeMode"
    FROM tenants t
    JOIN plans p ON p.id = t.plan_id
    LEFT JOIN tenant_settings ts ON ts.tenant_id = t.id
    LEFT JOIN (
      SELECT tenant_id, count(*)::int AS active_users
        FROM tenant_users
       WHERE status = 'active'
       GROUP BY tenant_id
    ) uc ON uc.tenant_id = t.id
`;

@Injectable()
export class TenantsAdminService {
  constructor(
    private readonly dataSource: DataSource,
    private readonly access: AccessService,
    private readonly audit: AuditService,
    private readonly invitations: InvitationsService,
  ) {}

  // ---------- lectura ----------

  async list(q: ListTenantsDto) {
    const w = new WhereBuilder();
    if (q.status) w.add((p) => `t.status = ${p}`, q.status);
    if (q.planId) w.add((p) => `t.plan_id = ${p}`, q.planId);
    if (q.search) {
      w.add(
        (p) =>
          `(t.name ILIKE ${p} OR t.slug ILIKE ${p} OR COALESCE(t.legal_name, '') ILIKE ${p} OR COALESCE(t.subdomain, '') ILIKE ${p})`,
        `%${escapeLike(q.search.trim())}%`,
      );
    }

    const [{ total }] = await this.dataSource.query(
      `SELECT count(*)::int AS total FROM tenants t ${w.sql}`,
      w.params,
    );

    const limit = w.push(q.limit);
    const offset = w.push(q.offset);
    const rows: TenantRawRow[] = await this.dataSource.query(
      `${TENANT_SELECT}
       ${w.sql}
       ORDER BY t.created_at DESC, t.id
       LIMIT ${limit} OFFSET ${offset}`,
      w.params,
    );

    return {
      items: rows.map((row) => this.formatTenant(row)),
      total,
      limit: q.limit,
      offset: q.offset,
    };
  }

  /**
   * Configuración pública del tenant (`GET /api/tenants/:slug/config`): identidad,
   * marca, módulos habilitados y preferencias regionales, para que el frontend se
   * pinte con la marca de la empresa antes de iniciar sesión.
   *
   * Solo expone lo que ya es visible en la pantalla de login: nada de contacto,
   * plan, límites ni usuarios. Un tenant suspendido o cancelado responde 404
   * igual que uno que no existe, para no revelar su estado.
   */
  async publicConfig(rawSlug: string) {
    const slug = rawSlug.trim().toLowerCase();
    const [row]: TenantRawRow[] = await this.dataSource.query(
      `${TENANT_SELECT} WHERE (t.slug = $1 OR t.subdomain = $1) AND t.status = 'active'
        ORDER BY (t.slug = $1) DESC LIMIT 1`,
      [slug],
    );
    if (!row) throw new NotFoundException('Tenant no encontrado');

    // Los mismos módulos que habilita AccessService (activos y del plan), para que
    // el menú no muestre nada que la API después rechace.
    const modules: { code: string }[] = await this.dataSource.query(
      `SELECT m.code FROM plan_modules pm JOIN modules m ON m.id = pm.module_id AND m.is_active
        WHERE pm.plan_id = $1`,
      [row.planId],
    );
    const features: Record<string, boolean> = Object.fromEntries(modules.map((m) => [m.code, true]));

    const { branding, settings } = this.formatTenant(row);
    return {
      tenant: {
        id: row.id,
        slug: row.slug,
        name: row.name,
        ...(row.legalName ? { legalName: row.legalName } : {}),
        status: 'active' as const,
        locale: row.locale,
        timezone: row.timezone,
        ...(row.customDomain ? { domain: row.customDomain } : {}),
      },
      branding,
      features,
      settings,
    };
  }

  async get(idOrSlug: string) {
    const tenantId = await this.resolveTenantId(idOrSlug);
    const [row]: TenantRawRow[] = await this.dataSource.query(
      `${TENANT_SELECT} WHERE t.id = $1`,
      [tenantId],
    );
    if (!row) throw new NotFoundException('Tenant no encontrado');

    const [modules, admins, adminInvitations] = await Promise.all([
      this.dataSource.query(
        `SELECT m.code FROM plan_modules pm JOIN modules m ON m.id = pm.module_id
          WHERE pm.plan_id = $1 ORDER BY m.code`,
        [row.planId],
      ),
      this.dataSource.query(
        `SELECT u.id AS "userId", u.email, u.first_name AS "firstName", u.last_name AS "lastName",
                tu.status
           FROM tenant_users tu
           JOIN users u ON u.id = tu.user_id
           JOIN roles r ON r.id = tu.role_id
          WHERE tu.tenant_id = $1 AND r.code = 'tenant_admin'
          ORDER BY u.email`,
        [tenantId],
      ),
      this.dataSource.query(
        `SELECT i.id, i.email, i.expires_at AS "expiresAt", (i.expires_at <= now()) AS expired
           FROM invitations i JOIN roles r ON r.id = i.role_id
          WHERE i.tenant_id = $1 AND r.code = 'tenant_admin'
            AND i.accepted_at IS NULL AND i.revoked_at IS NULL
          ORDER BY i.created_at DESC`,
        [tenantId],
      ),
    ]);

    return {
      ...this.formatTenant(row),
      modules: modules.map((m: { code: string }) => m.code),
      admins,
      adminInvitations,
    };
  }

  async checkAvailability(rawSubdomain: string) {
    const normalized = rawSubdomain.trim().toLowerCase();
    if (!normalized) {
      return { status: 'idle' as const };
    }

    const candidates = [normalized];
    for (let i = 1; i <= AVAILABILITY_SUGGESTION_ATTEMPTS; i += 1) {
      candidates.push(`${normalized}-${i}`);
    }

    const rows: { slug: string; subdomain: string | null }[] = await this.dataSource.query(
      `SELECT slug, lower(subdomain) AS subdomain
         FROM tenants
        WHERE slug = ANY($1) OR lower(subdomain) = ANY($1)`,
      [candidates],
    );

    const taken = new Set<string>();
    for (const r of rows) {
      taken.add(r.slug.toLowerCase());
      if (r.subdomain) taken.add(r.subdomain.toLowerCase());
    }

    const isTaken = (value: string) => RESERVED_SLUGS.has(value) || taken.has(value);
    if (!isTaken(normalized)) {
      return { status: 'available' as const };
    }

    const suggestion = candidates.slice(1).find((candidate) => !isTaken(candidate));
    return { status: 'taken' as const, suggestion };
  }

  // ---------- escritura ----------

  async create(dto: CreateTenantDto, actor: AuthUser, ip: string | null) {
    const slug = dto.slug.trim().toLowerCase();
    const subdomain = (dto.domain?.subdomain ?? slug).trim().toLowerCase();
    this.assertNotReserved(slug, subdomain);

    const adminEmail = (dto.admin?.email ?? dto.contactEmail)?.trim();
    if (!adminEmail) {
      throw new BadRequestException('Debes indicar el correo de contacto o administrador inicial');
    }

    try {
      const result = await this.dataSource.transaction(async (tx) => {
        const plan = await this.resolvePlan(tx, dto.planId, dto.planCode);

        const [role] = await tx.query(
          `SELECT id FROM roles WHERE code = 'tenant_admin' AND is_active`,
        );
        if (!role) throw new InternalServerErrorException('El rol tenant_admin no está sincronizado');

        const customDomain = dto.domain?.customDomain?.trim() || null;
        const [tenant] = await tx.query(
          `INSERT INTO tenants (
             name, legal_name, contact_email, sector, slug, subdomain, custom_domain,
             limits_override, feature_overrides, plan_id
           )
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8::jsonb, $9::jsonb, $10)
           RETURNING id`,
          [
            dto.name.trim(),
            dto.legalName?.trim() || null,
            (dto.contactEmail ?? adminEmail).trim(),
            dto.sector ?? 'servicios',
            slug,
            subdomain,
            customDomain,
            JSON.stringify(dto.limits ?? {}),
            JSON.stringify(dto.features ?? {}),
            plan.id,
          ],
        );

        await this.insertSettings(tx, tenant.id, dto.settings, dto.branding);

        const invitation = await this.invitations.create(tx, {
          tenantId: tenant.id,
          email: adminEmail,
          roleId: role.id,
          invitedBy: actor.userId,
        });

        await this.audit.log(
          {
            action: 'tenant.created',
            actorId: actor.userId,
            tenantId: tenant.id,
            entityType: 'tenant',
            entityId: tenant.id,
            ip,
            metadata: { slug, subdomain, planId: plan.id, adminInvitationId: invitation.id },
          },
          tx,
        );

        return { tenantId: tenant.id as string, invitation };
      });

      const emailSent = await this.invitations.deliver(
        result.invitation.id,
        result.invitation.token,
      );
      return {
        tenant: await this.get(result.tenantId),
        adminInvitation: {
          id: result.invitation.id,
          email: result.invitation.email,
          expiresAt: result.invitation.expiresAt,
          emailSent,
        },
      };
    } catch (e) {
      this.rethrowUniqueError(e);
      throw e;
    }
  }

  async update(idOrSlug: string, dto: UpdateTenantDto, actor: AuthUser, ip: string | null) {
    const id = await this.resolveTenantId(idOrSlug);
    const nextSlug = dto.slug?.trim().toLowerCase();
    const nextSubdomain = dto.domain?.subdomain?.trim().toLowerCase();
    if (nextSlug || nextSubdomain) {
      this.assertNotReserved(nextSlug ?? '', nextSubdomain ?? '');
    }

    try {
      await this.dataSource.transaction(async (tx) => {
        const [current] = await tx.query(
          `SELECT id, name, slug, plan_id AS "planId", status,
                  legal_name AS "legalName", contact_email AS "contactEmail",
                  sector, subdomain, custom_domain AS "customDomain",
                  limits_override AS "limitsOverride", feature_overrides AS "featureOverrides"
             FROM tenants WHERE id = $1 FOR UPDATE`,
          [id],
        );
        if (!current) throw new NotFoundException('Tenant no encontrado');
        if (current.status === 'cancelled') {
          throw new ConflictException('No se puede editar un tenant cancelado');
        }
        if (nextSlug && nextSlug !== current.slug) {
          throw new ConflictException('El identificador de la empresa no se puede modificar');
        }
        const currentSubdomain = ((current.subdomain as string | null) ?? (current.slug as string)).toLowerCase();
        if (nextSubdomain && nextSubdomain !== currentSubdomain) {
          throw new ConflictException('El subdominio de la empresa no se puede modificar');
        }

        let targetPlanId = current.planId as string;
        if (dto.planId || dto.planCode) {
          const plan = await this.resolvePlan(tx, dto.planId, dto.planCode);
          if (plan.id !== current.planId) {
            const [{ users }] = await tx.query(
              `SELECT count(*)::int AS users FROM tenant_users WHERE tenant_id = $1 AND status = 'active'`,
              [id],
            );
            if (users > plan.maxUsers) {
              throw new ConflictException(
                `El tenant tiene ${users} usuarios activos y el plan permite ${plan.maxUsers}.`,
              );
            }
            targetPlanId = plan.id;
          }
        }

        const mergedName = dto.name !== undefined ? dto.name.trim() : current.name;
        const mergedLegalName =
          dto.legalName !== undefined ? dto.legalName.trim() || null : current.legalName;
        const mergedEmail =
          dto.contactEmail !== undefined ? dto.contactEmail.trim() : current.contactEmail;
        const mergedSector = dto.sector ?? current.sector;
        const mergedSlug = nextSlug ?? current.slug;
        const mergedSubdomain = nextSubdomain ?? current.subdomain ?? mergedSlug;
        const mergedCustomDomain =
          dto.domain?.customDomain !== undefined
            ? dto.domain.customDomain.trim() || null
            : current.customDomain;
        const mergedLimits = dto.limits
          ? {
              ...current.limitsOverride,
              ...(dto.limits.users !== undefined ? { users: dto.limits.users } : {}),
              ...(dto.limits.projects !== undefined ? { projects: dto.limits.projects } : {}),
              ...(dto.limits.storageGb !== undefined ? { storageGb: dto.limits.storageGb } : {}),
            }
          : (current.limitsOverride ?? {});
        const mergedFeatures = dto.features ?? current.featureOverrides ?? {};

        await tx.query(
          `UPDATE tenants
              SET name = $1,
                  legal_name = $2,
                  contact_email = $3,
                  sector = $4,
                  slug = $5,
                  subdomain = $6,
                  custom_domain = $7,
                  limits_override = $8::jsonb,
                  feature_overrides = $9::jsonb,
                  plan_id = $10,
                  updated_at = now()
            WHERE id = $11`,
          [
            mergedName,
            mergedLegalName,
            mergedEmail,
            mergedSector,
            mergedSlug,
            mergedSubdomain,
            mergedCustomDomain,
            JSON.stringify(mergedLimits),
            JSON.stringify(mergedFeatures),
            targetPlanId,
            id,
          ],
        );

        await this.upsertSettings(tx, id, dto.settings, dto.branding);

        await this.audit.log(
          {
            action: 'tenant.updated',
            actorId: actor.userId,
            tenantId: id,
            entityType: 'tenant',
            entityId: id,
            ip,
            metadata: {
              slug: mergedSlug,
              planChanged: targetPlanId !== current.planId,
            },
          },
          tx,
        );
      });
    } catch (e) {
      this.rethrowUniqueError(e);
      throw e;
    }

    this.access.invalidateTenant(id);
    return this.get(id);
  }

  async rename(idOrSlug: string, name: string, actor: AuthUser, ip: string | null) {
    return this.update(idOrSlug, { name }, actor, ip);
  }

  /** Comentarios rápidos de cierre configurados para la empresa. */
  async quickComments(idOrSlug: string): Promise<string[]> {
    const tenantId = await this.resolveTenantId(idOrSlug);
    const [row] = await this.dataSource.query(
      `SELECT quick_comments AS "quickComments" FROM tenant_settings WHERE tenant_id = $1`,
      [tenantId],
    );
    return Array.isArray(row?.quickComments) ? row.quickComments : [];
  }

  async updateQuickComments(
    idOrSlug: string,
    comments: string[],
    actor: AuthUser,
    ip: string | null,
  ): Promise<string[]> {
    const tenantId = await this.resolveTenantId(idOrSlug);
    await this.dataSource.transaction(async (tx) => {
      await tx.query(
        `INSERT INTO tenant_settings (tenant_id, quick_comments)
         VALUES ($1, $2::jsonb)
         ON CONFLICT (tenant_id) DO UPDATE SET quick_comments = $2::jsonb, updated_at = now()`,
        [tenantId, JSON.stringify(comments)],
      );
      await this.audit.log(
        {
          action: 'tenant.quick_comments_updated',
          actorId: actor.userId,
          tenantId,
          entityType: 'tenant',
          entityId: tenantId,
          ip,
          metadata: { count: comments.length },
        },
        tx,
      );
    });
    return comments;
  }

  async changeStatus(
    idOrSlug: string,
    target: TenantStatus,
    reason: string | undefined,
    actor: AuthUser,
    ip: string | null,
  ) {
    const id = await this.resolveTenantId(idOrSlug);
    await this.dataSource.transaction(async (tx) => {
      const [t] = await tx.query(`SELECT status FROM tenants WHERE id = $1 FOR UPDATE`, [id]);
      if (!t) throw new NotFoundException('Tenant no encontrado');

      if (!STATUS_TRANSITIONS[t.status as TenantStatus].includes(target)) {
        throw new ConflictException(`No se puede pasar de ${t.status} a ${target}`);
      }
      await tx.query(`UPDATE tenants SET status = $1, updated_at = now() WHERE id = $2`, [target, id]);
      await this.audit.log(
        {
          action: STATUS_ACTIONS[target],
          actorId: actor.userId,
          tenantId: id,
          entityType: 'tenant',
          entityId: id,
          ip,
          metadata: { from: t.status, to: target, reason: reason ?? null },
        },
        tx,
      );
    });

    this.access.invalidateTenant(id);
    return this.get(id);
  }

  async changePlan(idOrSlug: string, planId: string, actor: AuthUser, ip: string | null) {
    const id = await this.resolveTenantId(idOrSlug);
    await this.dataSource.transaction(async (tx) => {
      const [t] = await tx.query(
        `SELECT plan_id AS "planId", status FROM tenants WHERE id = $1 FOR UPDATE`,
        [id],
      );
      if (!t) throw new NotFoundException('Tenant no encontrado');
      if (t.status === 'cancelled') throw new ConflictException('El tenant está cancelado');
      if (t.planId === planId) throw new BadRequestException('El tenant ya tiene ese plan');

      const [plan] = await tx.query(
        `SELECT is_active AS "isActive", max_users AS "maxUsers" FROM plans WHERE id = $1`,
        [planId],
      );
      if (!plan || !plan.isActive) throw new BadRequestException('Plan inexistente o inactivo');

      const [{ users }] = await tx.query(
        `SELECT count(*)::int AS users FROM tenant_users WHERE tenant_id = $1 AND status = 'active'`,
        [id],
      );
      if (users > plan.maxUsers) {
        throw new ConflictException(
          `El tenant tiene ${users} usuarios activos y el plan permite ${plan.maxUsers}. Desactiva usuarios primero.`,
        );
      }

      await tx.query(`UPDATE tenants SET plan_id = $1, updated_at = now() WHERE id = $2`, [
        planId,
        id,
      ]);
      await this.audit.log(
        {
          action: 'tenant.plan_changed',
          actorId: actor.userId,
          tenantId: id,
          entityType: 'tenant',
          entityId: id,
          ip,
          metadata: { from: t.planId, to: planId },
        },
        tx,
      );
    });

    this.access.invalidateTenant(id);
    return this.get(id);
  }

  async resolveTenantId(idOrSlug: string): Promise<string> {
    if (UUID_REGEX.test(idOrSlug)) {
      return idOrSlug;
    }

    const [row] = await this.dataSource.query(`SELECT id FROM tenants WHERE slug = $1`, [
      idOrSlug.trim().toLowerCase(),
    ]);
    if (!row) throw new NotFoundException('Tenant no encontrado');
    return row.id as string;
  }

  // ---------- internos ----------

  private formatTenant(row: TenantRawRow) {
    const planStorageGb = Math.max(1, Math.round(Number(row.storageLimitBytes) / BYTES_PER_GB));
    const limits: TenantLimitsDto = {
      users: row.limitsOverride?.users ?? row.maxUsers,
      projects: row.limitsOverride?.projects ?? row.maxProjects,
      storageGb: row.limitsOverride?.storageGb ?? planStorageGb,
    };

    return {
      id: row.id,
      name: row.name,
      slug: row.slug,
      legalName: row.legalName ?? undefined,
      contactEmail: row.contactEmail ?? undefined,
      sector: row.sector,
      status: row.status,
      planId: row.planId,
      planCode: row.planCode,
      planName: row.planName,
      maxUsers: row.maxUsers,
      activeUsers: row.activeUsers,
      domain: {
        subdomain: row.subdomain ?? row.slug,
        ...(row.customDomain ? { customDomain: row.customDomain } : {}),
      },
      branding: {
        ...(row.logoUrl ? { logoUrl: row.logoUrl } : {}),
        ...(row.faviconUrl ? { faviconUrl: row.faviconUrl } : {}),
        colors: {
          primary: row.primaryColor ?? DEFAULT_COLORS.primary,
          secondary: row.secondaryColor ?? DEFAULT_COLORS.secondary,
          accent: row.accentColor ?? DEFAULT_COLORS.accent,
          success: row.successColor ?? DEFAULT_COLORS.success,
          warning: row.warningColor ?? DEFAULT_COLORS.warning,
          danger: row.dangerColor ?? DEFAULT_COLORS.danger,
        },
        borderRadius: row.borderRadius,
        themeMode: row.themeMode,
      },
      settings: {
        locale: row.locale,
        timezone: row.timezone,
        currency: row.currency,
        dateFormat: row.dateFormat,
      },
      limits,
      features: row.featureOverrides ?? {},
      usage: {
        users: row.activeUsers,
        projects: 0,
        storageGb: 0,
      },
      createdAt: row.createdAt,
      updatedAt: row.updatedAt,
    };
  }

  private assertNotReserved(slug: string, subdomain: string): void {
    if (slug && RESERVED_SLUGS.has(slug)) {
      throw new BadRequestException('Ese slug está reservado');
    }
    if (subdomain && RESERVED_SLUGS.has(subdomain)) {
      throw new BadRequestException('Ese subdominio está reservado');
    }
  }

  private async resolvePlan(tx: EntityManager, planId?: string, planCode?: string) {
    if (!planId && !planCode) {
      throw new BadRequestException('Debes seleccionar un plan');
    }

    const [plan] = planId
      ? await tx.query(
          `SELECT id, is_active AS "isActive", max_users AS "maxUsers" FROM plans WHERE id = $1`,
          [planId],
        )
      : await tx.query(
          `SELECT id, is_active AS "isActive", max_users AS "maxUsers" FROM plans WHERE code = $1`,
          [planCode!.trim().toLowerCase()],
        );

    if (!plan || !plan.isActive) {
      throw new BadRequestException('Plan inexistente o inactivo');
    }
    return plan as { id: string; isActive: boolean; maxUsers: number };
  }

  private async insertSettings(
    tx: EntityManager,
    tenantId: string,
    settings?: TenantSettingsDto,
    branding?: TenantBrandingDto,
  ) {
    await tx.query(
      `INSERT INTO tenant_settings (
         tenant_id, locale, timezone, currency, date_format,
         logo_url, favicon_url, primary_color, secondary_color, accent_color,
         success_color, warning_color, danger_color, border_radius, theme_mode
       )
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15)`,
      [
        tenantId,
        settings?.locale ?? 'es-CO',
        settings?.timezone ?? 'America/Bogota',
        settings?.currency ?? 'COP',
        settings?.dateFormat ?? 'DD/MM/YYYY',
        branding?.logoUrl?.trim() || null,
        branding?.faviconUrl?.trim() || null,
        branding?.colors?.primary ?? null,
        branding?.colors?.secondary ?? null,
        branding?.colors?.accent ?? null,
        branding?.colors?.success ?? null,
        branding?.colors?.warning ?? null,
        branding?.colors?.danger ?? null,
        branding?.borderRadius ?? '0.75rem',
        branding?.themeMode ?? 'system',
      ],
    );
  }

  private async upsertSettings(
    tx: EntityManager,
    tenantId: string,
    settings?: TenantSettingsDto,
    branding?: TenantBrandingDto,
  ) {
    if (!settings && !branding) return;

    const [existing] = await tx.query(
      `SELECT locale, timezone, currency, date_format AS "dateFormat",
              logo_url AS "logoUrl", favicon_url AS "faviconUrl",
              primary_color AS "primaryColor", secondary_color AS "secondaryColor",
              accent_color AS "accentColor", success_color AS "successColor",
              warning_color AS "warningColor", danger_color AS "dangerColor",
              border_radius AS "borderRadius", theme_mode AS "themeMode"
         FROM tenant_settings WHERE tenant_id = $1 FOR UPDATE`,
      [tenantId],
    );

    if (!existing) {
      await this.insertSettings(tx, tenantId, settings, branding);
      return;
    }

    await tx.query(
      `UPDATE tenant_settings
          SET locale = $1,
              timezone = $2,
              currency = $3,
              date_format = $4,
              logo_url = $5,
              favicon_url = $6,
              primary_color = $7,
              secondary_color = $8,
              accent_color = $9,
              success_color = $10,
              warning_color = $11,
              danger_color = $12,
              border_radius = $13,
              theme_mode = $14,
              updated_at = now()
        WHERE tenant_id = $15`,
      [
        settings?.locale ?? existing.locale,
        settings?.timezone ?? existing.timezone,
        settings?.currency ?? existing.currency,
        settings?.dateFormat ?? existing.dateFormat,
        branding?.logoUrl !== undefined ? branding.logoUrl.trim() || null : existing.logoUrl,
        branding?.faviconUrl !== undefined
          ? branding.faviconUrl.trim() || null
          : existing.faviconUrl,
        branding?.colors?.primary ?? existing.primaryColor,
        branding?.colors?.secondary ?? existing.secondaryColor,
        branding?.colors?.accent ?? existing.accentColor,
        branding?.colors?.success ?? existing.successColor,
        branding?.colors?.warning ?? existing.warningColor,
        branding?.colors?.danger ?? existing.dangerColor,
        branding?.borderRadius ?? existing.borderRadius,
        branding?.themeMode ?? existing.themeMode,
        tenantId,
      ],
    );
  }

  private rethrowUniqueError(e: unknown): void {
    if (isUniqueViolation(e, 'slug')) {
      throw new ConflictException('Ese slug ya está en uso');
    }
    if (isUniqueViolation(e, 'subdomain')) {
      throw new ConflictException('Ese subdominio ya está en uso');
    }
    if (isUniqueViolation(e, 'custom_domain')) {
      throw new ConflictException('Ese dominio propio ya está asignado a otra empresa');
    }
  }
}
