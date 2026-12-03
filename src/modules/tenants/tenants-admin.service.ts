import {
  BadRequestException, ConflictException, Injectable, InternalServerErrorException, NotFoundException,
} from '@nestjs/common';
import { DataSource } from 'typeorm';
import { AuthUser } from '../../common/auth/auth-user';
import { escapeLike, isUniqueViolation, WhereBuilder } from '../../common/db-utils';
import { AccessService } from '../access-control/access.service';
import { AuditService } from '../audit/audit.service';
import { RESERVED_SLUGS, STATUS_TRANSITIONS, TenantStatus } from './constants';
import { CreateTenantDto, ListTenantsDto } from './dto';
import { InvitationsService } from '../members/invitations.service';

const STATUS_ACTIONS: Record<TenantStatus, string> = {
  suspended: 'tenant.suspended',
  active: 'tenant.reactivated',
  cancelled: 'tenant.cancelled',
};

@Injectable()
export class TenantsAdminService {
  constructor(
    private readonly dataSource: DataSource,
    private readonly access: AccessService,
    private readonly audit: AuditService,
    private readonly invitations: InvitationsService
  ) {}

  // ---------- lectura ----------

  async list(q: ListTenantsDto) {
    const w = new WhereBuilder();
    if (q.status) w.add((p) => `t.status = ${p}`, q.status);
    if (q.planId) w.add((p) => `t.plan_id = ${p}`, q.planId);
    if (q.search) {
      w.add((p) => `(t.name ILIKE ${p} OR t.slug ILIKE ${p})`, `%${escapeLike(q.search!)}%`);
    }

    const [{ total }] = await this.dataSource.query(
      `SELECT count(*)::int AS total FROM tenants t ${w.sql}`, w.params,
    );

    const limit = w.push(q.limit);
    const offset = w.push(q.offset);
    const items = await this.dataSource.query(
      `SELECT t.id, t.name, t.slug, t.status, t.created_at AS "createdAt",
              p.id AS "planId", p.name AS "planName",
              (SELECT count(*)::int FROM tenant_users tu
                WHERE tu.tenant_id = t.id AND tu.status = 'active') AS "activeUsers"
         FROM tenants t JOIN plans p ON p.id = t.plan_id
         ${w.sql}
        ORDER BY t.created_at DESC, t.id
        LIMIT ${limit} OFFSET ${offset}`,
      w.params,
    );
    return { items, total, limit: q.limit, offset: q.offset };
  }

  async get(id: string) {
    const [tenant] = await this.dataSource.query(
      `SELECT t.id, t.name, t.slug, t.status, t.created_at AS "createdAt", t.updated_at AS "updatedAt",
              p.id AS "planId", p.code AS "planCode", p.name AS "planName", p.max_users AS "maxUsers",
              (SELECT count(*)::int FROM tenant_users tu
                WHERE tu.tenant_id = t.id AND tu.status = 'active') AS "activeUsers"
         FROM tenants t JOIN plans p ON p.id = t.plan_id
        WHERE t.id = $1`,
      [id],
    );
    if (!tenant) throw new NotFoundException('Tenant no encontrado');

    const [modules, admins, adminInvitations] = await Promise.all([
      this.dataSource.query(
        `SELECT m.code FROM plan_modules pm JOIN modules m ON m.id = pm.module_id
          WHERE pm.plan_id = $1 ORDER BY m.code`,
        [tenant.planId],
      ),
      this.dataSource.query(
        `SELECT u.id AS "userId", u.email, u.first_name AS "firstName", u.last_name AS "lastName",
                tu.status
           FROM tenant_users tu
           JOIN users u ON u.id = tu.user_id
           JOIN roles r ON r.id = tu.role_id
          WHERE tu.tenant_id = $1 AND r.code = 'tenant_admin'
          ORDER BY u.email`,
        [id],
      ),
      this.dataSource.query(
        `SELECT i.id, i.email, i.expires_at AS "expiresAt", (i.expires_at <= now()) AS expired
          FROM invitations i JOIN roles r ON r.id = i.role_id
          WHERE i.tenant_id = $1 AND r.code = 'tenant_admin'
            AND i.accepted_at IS NULL AND i.revoked_at IS NULL
          ORDER BY i.created_at DESC`,
        [id],
      ),
    ]);
    return { ...tenant, modules: modules.map((m: { code: string }) => m.code), admins, adminInvitations };
  }

  // ---------- escritura ----------

  async create(dto: CreateTenantDto, actor: AuthUser, ip: string | null) {
  if (RESERVED_SLUGS.has(dto.slug)) throw new BadRequestException('Ese slug está reservado');

  try {
    const result = await this.dataSource.transaction(async (tx) => {
      const [plan] = await tx.query(`SELECT is_active AS "isActive" FROM plans WHERE id = $1`, [dto.planId]);
      if (!plan || !plan.isActive) throw new BadRequestException('Plan inexistente o inactivo');

      const [role] = await tx.query(`SELECT id FROM roles WHERE code = 'tenant_admin' AND is_active`);
      if (!role) throw new InternalServerErrorException('El rol tenant_admin no está sincronizado');

      const [tenant] = await tx.query(
        `INSERT INTO tenants (name, slug, plan_id) VALUES ($1, $2, $3) RETURNING id`,
        [dto.name.trim(), dto.slug, dto.planId],
      );
      await tx.query(`INSERT INTO tenant_settings (tenant_id) VALUES ($1)`, [tenant.id]);

      const invitation = await this.invitations.create(tx, {
        tenantId: tenant.id, email: dto.admin.email, roleId: role.id, invitedBy: actor.userId,
      });

      await this.audit.log({
        action: 'tenant.created', actorId: actor.userId, tenantId: tenant.id,
        entityType: 'tenant', entityId: tenant.id, ip,
        metadata: { slug: dto.slug, planId: dto.planId, adminInvitationId: invitation.id },
      }, tx);

      return { tenantId: tenant.id as string, invitation };
    });

    const emailSent = await this.invitations.deliver(result.invitation.id, result.invitation.token);
    return {
      tenant: await this.get(result.tenantId),
      adminInvitation: {
        id: result.invitation.id, email: result.invitation.email,
        expiresAt: result.invitation.expiresAt, emailSent,
      },
    };
  } catch (e) {
    if (isUniqueViolation(e, 'slug')) throw new ConflictException('Ese slug ya está en uso');
    throw e;
  }
}

  async rename(id: string, name: string, actor: AuthUser, ip: string | null) {
    await this.dataSource.transaction(async (tx) => {
      const [t] = await tx.query(`SELECT name FROM tenants WHERE id = $1 FOR UPDATE`, [id]);
      if (!t) throw new NotFoundException('Tenant no encontrado');
      const next = name.trim();
      if (t.name === next) return;

      await tx.query(`UPDATE tenants SET name = $1, updated_at = now() WHERE id = $2`, [next, id]);
      await this.audit.log({
        action: 'tenant.updated', actorId: actor.userId, tenantId: id, entityType: 'tenant', entityId: id, ip,
        metadata: { changes: { name: { from: t.name, to: next } } },
      }, tx);
    });
    return this.get(id);
  }

  async changeStatus(id: string, target: TenantStatus, reason: string | undefined, actor: AuthUser, ip: string | null) {
    await this.dataSource.transaction(async (tx) => {
      const [t] = await tx.query(`SELECT status FROM tenants WHERE id = $1 FOR UPDATE`, [id]);
      if (!t) throw new NotFoundException('Tenant no encontrado');

      if (!STATUS_TRANSITIONS[t.status as TenantStatus].includes(target)) {
        throw new ConflictException(`No se puede pasar de ${t.status} a ${target}`);
      }
      await tx.query(`UPDATE tenants SET status = $1, updated_at = now() WHERE id = $2`, [target, id]);
      await this.audit.log({
        action: STATUS_ACTIONS[target], actorId: actor.userId, tenantId: id,
        entityType: 'tenant', entityId: id, ip,
        metadata: { from: t.status, to: target, reason: reason ?? null },
      }, tx);
    });

    // Tras el commit: el acceso se corta de inmediato. El refresh también falla,
    // porque hasActiveMembership exige tenant activo.
    this.access.invalidateTenant(id);
    return this.get(id);
  }

  async changePlan(id: string, planId: string, actor: AuthUser, ip: string | null) {
    await this.dataSource.transaction(async (tx) => {
      const [t] = await tx.query(`SELECT plan_id AS "planId", status FROM tenants WHERE id = $1 FOR UPDATE`, [id]);
      if (!t) throw new NotFoundException('Tenant no encontrado');
      if (t.status === 'cancelled') throw new ConflictException('El tenant está cancelado');
      if (t.planId === planId) throw new BadRequestException('El tenant ya tiene ese plan');

      const [plan] = await tx.query(
        `SELECT is_active AS "isActive", max_users AS "maxUsers" FROM plans WHERE id = $1`, [planId],
      );
      if (!plan || !plan.isActive) throw new BadRequestException('Plan inexistente o inactivo');

      const [{ users }] = await tx.query(
        `SELECT count(*)::int AS users FROM tenant_users WHERE tenant_id = $1 AND status = 'active'`, [id],
      );
      if (users > plan.maxUsers) {
        throw new ConflictException(
          `El tenant tiene ${users} usuarios activos y el plan permite ${plan.maxUsers}. Desactiva usuarios primero.`,
        );
      }

      await tx.query(`UPDATE tenants SET plan_id = $1, updated_at = now() WHERE id = $2`, [planId, id]);
      await this.audit.log({
        action: 'tenant.plan_changed', actorId: actor.userId, tenantId: id,
        entityType: 'tenant', entityId: id, ip, metadata: { from: t.planId, to: planId },
      }, tx);
    });

    this.access.invalidateTenant(id);
    return this.get(id);
  }
}