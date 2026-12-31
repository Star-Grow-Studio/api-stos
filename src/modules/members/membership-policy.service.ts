import {
  BadRequestException, ConflictException, ForbiddenException, Injectable, NotFoundException,
} from '@nestjs/common';
import { EntityManager } from 'typeorm';
import { isAdminSql } from '../access-control/groups.sql';

/** Acepta tanto un EntityManager de transacción como el DataSource. */
export type Db = Pick<EntityManager, 'query'>;

/** Lo que cuenta de quien actúa para decidir a quién puede tocar. */
export interface ActorMembership {
  isAdmin: boolean;
  permissions: string[];
  /** Grupos a los que alguno de los suyos le permite sumar personas. */
  assignable: string[];
}

@Injectable()
export class MembershipPolicyService {
  /** Bloquea la fila del tenant: serializa invitaciones, aceptaciones, reactivaciones y cambios de grupo. */
  async lockActiveTenant(tx: Db, tenantId: string) {
    const [t] = await tx.query(`SELECT id, name, status FROM tenants WHERE id = $1 FOR UPDATE`, [tenantId]);
    if (!t) throw new NotFoundException('Tenant no encontrado');
    if (t.status !== 'active') throw new ConflictException('El tenant no está activo');
    return t as { id: string; name: string };
  }

  /**
   * Invitar y reactivar cuentan miembros activos + invitaciones pendientes vigentes.
   * Aceptar cuenta solo activos: la invitación ya tenía el cupo reservado.
   */
  async assertSeatAvailable(tx: Db, tenantId: string, countPending: boolean) {
    const [r] = await tx.query(
      `SELECT p.max_users AS "maxUsers",
              (SELECT count(*)::int FROM tenant_users tu
                WHERE tu.tenant_id = t.id AND tu.status = 'active') AS active,
              (SELECT count(*)::int FROM invitations i
                WHERE i.tenant_id = t.id AND i.accepted_at IS NULL
                  AND i.revoked_at IS NULL AND i.expires_at > now()) AS pending
         FROM tenants t JOIN plans p ON p.id = t.plan_id
        WHERE t.id = $1`,
      [tenantId],
    );
    const used = r.active + (countPending ? r.pending : 0);
    if (used >= r.maxUsers) {
      throw new ConflictException({
        message: `El plan permite ${r.maxUsers} usuarios y ya hay ${r.active} activos` +
          (countPending ? ` y ${r.pending} invitaciones pendientes.` : '.'),
        code: 'USER_LIMIT_REACHED',
        maxUsers: r.maxUsers, active: r.active, pending: r.pending,
      });
    }
  }

  async requireActor(db: Db, tenantId: string, userId: string): Promise<ActorMembership> {
    const [actor] = await db.query(
      `SELECT ${isAdminSql('tu.id')} AS "isAdmin",
              ARRAY(SELECT p.code::text FROM tenant_member_permissions(tu.id) mp
                      JOIN permissions p ON p.id = mp.permission_id) AS permissions,
              ARRAY(SELECT DISTINCT a.target_group_id FROM permission_group_members m
                      JOIN permission_group_assignables a ON a.group_id = m.group_id
                     WHERE m.tenant_user_id = tu.id) AS assignable
         FROM tenant_users tu
        WHERE tu.tenant_id = $1 AND tu.user_id = $2 AND tu.status = 'active'`,
      [tenantId, userId],
    );
    if (!actor) throw new ForbiddenException('Sin membresía activa');
    return actor;
  }

  async adminGroup(db: Db, tenantId: string): Promise<{ id: string; name: string }> {
    const [group] = await db.query(`SELECT id, name FROM permission_groups WHERE tenant_id = $1 AND is_admin`, [tenantId]);
    if (!group) throw new NotFoundException('La empresa no tiene grupo de administradores');
    return group;
  }

  /** Valida que los grupos sean de la empresa. Sin lista, el que marcó para las invitaciones de proyecto. */
  async resolveGroups(db: Db, tenantId: string, ids?: string[]): Promise<{ ids: string[]; names: string[] }> {
    const rows: { id: string; name: string }[] = await db.query(
      `SELECT id, name FROM permission_groups
        WHERE tenant_id = $1 AND CASE WHEN $2::uuid[] IS NULL THEN is_default ELSE id = ANY($2) END
        ORDER BY lower(name)`,
      [tenantId, ids ?? null],
    );
    if (rows.length !== (ids ? new Set(ids).size : 1)) {
      throw new BadRequestException({ message: 'Alguno de los grupos no existe en esta empresa', code: 'GROUP_NOT_FOUND' });
    }
    return { ids: rows.map((r) => r.id), names: rows.map((r) => r.name) };
  }

  canAssign(actor: ActorMembership, groupIds: readonly string[]): boolean {
    return actor.isAdmin || groupIds.every((id) => actor.assignable.includes(id));
  }

  assertCanAssign(actor: ActorMembership, groupIds: readonly string[]) {
    if (!this.canAssign(actor, groupIds)) {
      throw new ForbiddenException({
        message: 'Tu grupo no te permite agregar o quitar personas de ese grupo',
        code: 'GROUP_NOT_ASSIGNABLE',
      });
    }
  }

  /** Solo se gestiona a quien está por completo dentro de los grupos que uno puede asignar. */
  assertCanManage(actor: ActorMembership, targetGroupIds: readonly string[]) {
    if (!this.canAssign(actor, targetGroupIds)) {
      throw new ForbiddenException({
        message: 'No puedes gestionar a una persona que está en grupos fuera de tu alcance',
        code: 'USER_NOT_MANAGEABLE',
      });
    }
  }

  /** El tenant debe conservar siempre al menos un administrador activo. Se comprueba tras el cambio. */
  async assertHasAdmin(db: Db, tenantId: string) {
    const [r] = await db.query(
      `SELECT EXISTS (SELECT 1 FROM tenant_users tu
                       WHERE tu.tenant_id = $1 AND tu.status = 'active' AND ${isAdminSql('tu.id')}) AS ok`,
      [tenantId],
    );
    if (!r.ok) {
      throw new ConflictException({ message: 'La empresa debe conservar al menos un administrador activo', code: 'LAST_ADMIN' });
    }
  }
}
