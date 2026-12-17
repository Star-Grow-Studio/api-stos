import { ConflictException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { DataSource, EntityManager } from 'typeorm';
import { AuthUser } from '../../common/auth/auth-user';
import { escapeLike, WhereBuilder } from '../../common/db-utils';
import { AccessService } from '../access-control/access.service';
import { AuditService } from '../audit/audit.service';
import { ListMembersDto } from './dto';
import { MembershipPolicyService } from './membership-policy.service';

interface Target { id: string; roleId: string; roleCode: string; status: string }

@Injectable()
export class MembersService {
  constructor(
    private readonly dataSource: DataSource,
    private readonly policy: MembershipPolicyService,
    private readonly access: AccessService,
    private readonly audit: AuditService,
  ) {}

  // ---------- lectura ----------

  async list(tenantId: string, actor: AuthUser, q: ListMembersDto) {
    const actorRoleId = await this.policy.requireActorRole(this.dataSource, tenantId, actor.userId);

    const count = new WhereBuilder();
    this.filters(count, tenantId, q);
    const [{ total }] = await this.dataSource.query(
      `SELECT count(*)::int AS total
         FROM tenant_users tu JOIN users u ON u.id = tu.user_id ${count.sql}`,
      count.params,
    );

    const w = new WhereBuilder();
    this.filters(w, tenantId, q);
    const self = w.push(actor.userId);
    const role = w.push(actorRoleId);
    const tenant = w.push(tenantId);
    const limit = w.push(q.limit);
    const offset = w.push(q.offset);

    const items = await this.dataSource.query(
      `SELECT u.id AS "userId", u.email, u.first_name AS "firstName", u.last_name AS "lastName",
              tu.status, tu.created_at AS "joinedAt",
              r.code AS "roleCode", r.name AS "roleName",
              (u.id = ${self}) AS "isSelf",
              -- la UI usa este flag para habilitar o no las acciones
              (u.id <> ${self} AND NOT EXISTS (
                 SELECT 1 FROM tenant_role_permissions(${tenant}, tu.role_id) t
                  WHERE NOT EXISTS (SELECT 1 FROM tenant_role_permissions(${tenant}, ${role}) a
                                     WHERE a.permission_id = t.permission_id)
              )) AS manageable
         FROM tenant_users tu
         JOIN users u ON u.id = tu.user_id
         JOIN roles r ON r.id = tu.role_id
         ${w.sql}
        ORDER BY lower(u.email)
        LIMIT ${limit} OFFSET ${offset}`,
      w.params,
    );
    return { items, total, limit: q.limit, offset: q.offset };
  }

  /** Roles que el actor puede asignar (los que caben dentro de sus propios permisos). */
  async listAssignableRoles(tenantId: string, actor: AuthUser) {
    const actorRoleId = await this.policy.requireActorRole(this.dataSource, tenantId, actor.userId);
    return this.dataSource.query(
      `SELECT r.code, r.name, r.description
         FROM roles r
        WHERE r.scope = 'tenant' AND r.is_active
          AND NOT EXISTS (
            SELECT 1 FROM tenant_role_permissions($2, r.id) t
             WHERE NOT EXISTS (SELECT 1 FROM tenant_role_permissions($2, $1) a
                                WHERE a.permission_id = t.permission_id))
        ORDER BY r.name`,
      [actorRoleId, tenantId],
    );
  }

  // ---------- escritura ----------

  async changeRole(tenantId: string, targetUserId: string, roleCode: string, actor: AuthUser, ip: string | null) {
    const result = await this.dataSource.transaction(async (tx) => {
      await this.policy.lockActiveTenant(tx, tenantId);
      const actorRoleId = await this.policy.requireActorRole(tx, tenantId, actor.userId);
      const target = await this.loadTarget(tx, tenantId, targetUserId);
      this.assertNotSelf(actor, targetUserId);
      await this.policy.assertCanManage(tx, tenantId, actorRoleId, target.roleId);

      const next = await this.policy.findTenantRole(tx, roleCode);
      if (next.id === target.roleId) return { changed: false, roleCode: next.code, roleName: next.name };
      await this.policy.assertCanAssign(tx, tenantId, actorRoleId, next.id);

      if (target.status === 'active' && target.roleCode === 'tenant_admin' && next.code !== 'tenant_admin') {
        await this.policy.assertNotLastAdmin(tx, tenantId, targetUserId);
      }

      await tx.query(`UPDATE tenant_users SET role_id = $1, updated_at = now() WHERE id = $2`, [next.id, target.id]);
      await this.audit.log({
        action: 'member.role_changed', actorId: actor.userId, tenantId,
        entityType: 'tenant_user', entityId: target.id, ip,
        metadata: { userId: targetUserId, from: target.roleCode, to: next.code },
      }, tx);
      return { changed: true, roleCode: next.code, roleName: next.name };
    });

    if (result.changed) this.access.invalidateUser(targetUserId); // tras el commit
    return { userId: targetUserId, roleCode: result.roleCode, roleName: result.roleName };
  }

  async deactivate(tenantId: string, targetUserId: string, actor: AuthUser, ip: string | null) {
    await this.dataSource.transaction(async (tx) => {
      await this.policy.lockActiveTenant(tx, tenantId);
      const actorRoleId = await this.policy.requireActorRole(tx, tenantId, actor.userId);
      const target = await this.loadTarget(tx, tenantId, targetUserId);
      this.assertNotSelf(actor, targetUserId);
      await this.policy.assertCanManage(tx, tenantId, actorRoleId, target.roleId);
      if (target.status !== 'active') throw new ConflictException('El usuario ya está inactivo');
      if (target.roleCode === 'tenant_admin') await this.policy.assertNotLastAdmin(tx, tenantId, targetUserId);

      await tx.query(`UPDATE tenant_users SET status = 'inactive', updated_at = now() WHERE id = $1`, [target.id]);
      // Cierra sus sesiones en este tenant (las de otros contextos no se tocan)
      await tx.query(
        `UPDATE refresh_tokens SET revoked_at = now()
          WHERE user_id = $1 AND tenant_id = $2 AND revoked_at IS NULL`,
        [targetUserId, tenantId],
      );
      await this.audit.log({
        action: 'member.deactivated', actorId: actor.userId, tenantId,
        entityType: 'tenant_user', entityId: target.id, ip, metadata: { userId: targetUserId },
      }, tx);
    });

    this.access.invalidateUser(targetUserId);
    return { userId: targetUserId, status: 'inactive' as const };
  }

  async reactivate(tenantId: string, targetUserId: string, actor: AuthUser, ip: string | null) {
    await this.dataSource.transaction(async (tx) => {
      await this.policy.lockActiveTenant(tx, tenantId);
      const actorRoleId = await this.policy.requireActorRole(tx, tenantId, actor.userId);
      const target = await this.loadTarget(tx, tenantId, targetUserId);
      this.assertNotSelf(actor, targetUserId);
      await this.policy.assertCanManage(tx, tenantId, actorRoleId, target.roleId);
      if (target.status !== 'inactive') throw new ConflictException('El usuario no está inactivo');

      await this.policy.assertSeatAvailable(tx, tenantId, true);
      await tx.query(`UPDATE tenant_users SET status = 'active', updated_at = now() WHERE id = $1`, [target.id]);
      await this.audit.log({
        action: 'member.reactivated', actorId: actor.userId, tenantId,
        entityType: 'tenant_user', entityId: target.id, ip, metadata: { userId: targetUserId },
      }, tx);
    });

    this.access.invalidateUser(targetUserId);
    return { userId: targetUserId, status: 'active' as const };
  }

  // ---------- internos ----------

  private filters(w: WhereBuilder, tenantId: string, q: ListMembersDto) {
    w.add((p) => `tu.tenant_id = ${p}`, tenantId);
    if (q.status) w.add((p) => `tu.status = ${p}`, q.status);
    if (q.search) {
      w.add(
        (p) => `(u.email ILIKE ${p} OR u.first_name ILIKE ${p} OR u.last_name ILIKE ${p})`,
        `%${escapeLike(q.search)}%`,
      );
    }
  }

  private async loadTarget(tx: EntityManager, tenantId: string, userId: string): Promise<Target> {
    const [t] = await tx.query(
      `SELECT tu.id, tu.role_id AS "roleId", tu.status, r.code AS "roleCode"
         FROM tenant_users tu JOIN roles r ON r.id = tu.role_id
        WHERE tu.tenant_id = $1 AND tu.user_id = $2
        FOR UPDATE OF tu`,
      [tenantId, userId],
    );
    if (!t) throw new NotFoundException('Usuario no encontrado en este tenant');
    return t;
  }

  private assertNotSelf(actor: AuthUser, targetUserId: string) {
    if (actor.userId === targetUserId) {
      throw new ForbiddenException({ message: 'No puedes modificar tu propia cuenta', code: 'CANNOT_MODIFY_SELF' });
    }
  }
}