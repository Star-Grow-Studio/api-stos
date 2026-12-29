import { ConflictException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { DataSource, EntityManager } from 'typeorm';
import { AuthUser } from '../../common/auth/auth-user';
import { escapeLike, WhereBuilder } from '../../common/db-utils';
import { AccessService } from '../access-control/access.service';
import { groupsJsonSql, isAdminSql } from '../access-control/groups.sql';
import { AuditService } from '../audit/audit.service';
import { ListMembersDto } from './dto';
import { MembershipPolicyService } from './membership-policy.service';

interface Target { id: string; groupIds: string[]; isAdmin: boolean; status: string }

@Injectable()
export class MembersService {
  constructor(
    private readonly dataSource: DataSource,
    private readonly policy: MembershipPolicyService,
    private readonly access: AccessService,
    private readonly audit: AuditService,
  ) {}

  // ---------- lectura ----------

  async list(tenantId: string, user: AuthUser, q: ListMembersDto) {
    const actor = await this.policy.requireActor(this.dataSource, tenantId, user.userId);

    const count = new WhereBuilder();
    this.filters(count, tenantId, q);
    const [{ total }] = await this.dataSource.query(
      `SELECT count(*)::int AS total
         FROM tenant_users tu JOIN users u ON u.id = tu.user_id ${count.sql}`,
      count.params,
    );

    const w = new WhereBuilder();
    this.filters(w, tenantId, q);
    const self = w.push(user.userId);
    const isAdmin = w.push(actor.isAdmin);
    const assignable = w.push(actor.assignable);
    const limit = w.push(q.limit);
    const offset = w.push(q.offset);

    const items = await this.dataSource.query(
      `SELECT u.id AS "userId", u.email, u.first_name AS "firstName", u.last_name AS "lastName",
              tu.status, tu.created_at AS "joinedAt",
              ${groupsJsonSql('tu.id')} AS groups,
              (u.id = ${self}) AS "isSelf",
              -- la UI usa este flag para habilitar o no las acciones
              (u.id <> ${self} AND (${isAdmin}::boolean OR NOT EXISTS (
                 SELECT 1 FROM permission_group_members x
                  WHERE x.tenant_user_id = tu.id AND NOT x.group_id = ANY(${assignable}::uuid[])
              ))) AS manageable
         FROM tenant_users tu
         JOIN users u ON u.id = tu.user_id
         ${w.sql}
        ORDER BY lower(u.email)
        LIMIT ${limit} OFFSET ${offset}`,
      w.params,
    );
    return { items, total, limit: q.limit, offset: q.offset };
  }

  // ---------- escritura ----------

  /** Reemplaza los grupos de una persona. Solo cuentan los que cambian: los demás pueden quedar fuera de su alcance. */
  async setGroups(tenantId: string, targetUserId: string, groupIds: string[], user: AuthUser, ip: string | null) {
    await this.dataSource.transaction(async (tx) => {
      await this.policy.lockActiveTenant(tx, tenantId);
      const actor = await this.policy.requireActor(tx, tenantId, user.userId);
      const target = await this.loadTarget(tx, tenantId, targetUserId);
      this.assertNotSelf(user, targetUserId);

      const next = groupIds.length ? (await this.policy.resolveGroups(tx, tenantId, groupIds)).ids : [];
      const added = next.filter((id) => !target.groupIds.includes(id));
      const removed = target.groupIds.filter((id) => !next.includes(id));
      if (!added.length && !removed.length) return;
      this.policy.assertCanAssign(actor, [...added, ...removed]);

      await tx.query(`DELETE FROM permission_group_members WHERE tenant_user_id = $1 AND group_id = ANY($2::uuid[])`, [
        target.id, removed,
      ]);
      await tx.query(
        `INSERT INTO permission_group_members (group_id, tenant_user_id, tenant_id) SELECT g, $2, $3 FROM unnest($1::uuid[]) g`,
        [added, target.id, tenantId],
      );
      if (target.isAdmin) await this.policy.assertHasAdmin(tx, tenantId);
      await this.audit.log({
        action: 'member.groups_changed', actorId: user.userId, tenantId,
        entityType: 'tenant_user', entityId: target.id, ip,
        metadata: { userId: targetUserId, added, removed },
      }, tx);
    });

    this.access.invalidateUser(targetUserId); // tras el commit
    return { userId: targetUserId, groupIds };
  }

  async deactivate(tenantId: string, targetUserId: string, user: AuthUser, ip: string | null) {
    await this.dataSource.transaction(async (tx) => {
      await this.policy.lockActiveTenant(tx, tenantId);
      const actor = await this.policy.requireActor(tx, tenantId, user.userId);
      const target = await this.loadTarget(tx, tenantId, targetUserId);
      this.assertNotSelf(user, targetUserId);
      this.policy.assertCanManage(actor, target.groupIds);
      if (target.status !== 'active') throw new ConflictException('El usuario ya está inactivo');

      await tx.query(`UPDATE tenant_users SET status = 'inactive', updated_at = now() WHERE id = $1`, [target.id]);
      if (target.isAdmin) await this.policy.assertHasAdmin(tx, tenantId);
      // Cierra sus sesiones en este tenant (las de otros contextos no se tocan)
      await tx.query(
        `UPDATE refresh_tokens SET revoked_at = now()
          WHERE user_id = $1 AND tenant_id = $2 AND revoked_at IS NULL`,
        [targetUserId, tenantId],
      );
      await this.audit.log({
        action: 'member.deactivated', actorId: user.userId, tenantId,
        entityType: 'tenant_user', entityId: target.id, ip, metadata: { userId: targetUserId },
      }, tx);
    });

    this.access.invalidateUser(targetUserId);
    return { userId: targetUserId, status: 'inactive' as const };
  }

  async reactivate(tenantId: string, targetUserId: string, user: AuthUser, ip: string | null) {
    await this.dataSource.transaction(async (tx) => {
      await this.policy.lockActiveTenant(tx, tenantId);
      const actor = await this.policy.requireActor(tx, tenantId, user.userId);
      const target = await this.loadTarget(tx, tenantId, targetUserId);
      this.assertNotSelf(user, targetUserId);
      this.policy.assertCanManage(actor, target.groupIds);
      if (target.status !== 'inactive') throw new ConflictException('El usuario no está inactivo');

      await this.policy.assertSeatAvailable(tx, tenantId, true);
      await tx.query(`UPDATE tenant_users SET status = 'active', updated_at = now() WHERE id = $1`, [target.id]);
      await this.audit.log({
        action: 'member.reactivated', actorId: user.userId, tenantId,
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
      `SELECT tu.id, tu.status, ${isAdminSql('tu.id')} AS "isAdmin",
              ARRAY(SELECT m.group_id FROM permission_group_members m WHERE m.tenant_user_id = tu.id) AS "groupIds"
         FROM tenant_users tu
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