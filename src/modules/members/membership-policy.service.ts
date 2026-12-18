import {
  BadRequestException, ConflictException, ForbiddenException, Injectable, NotFoundException,
} from '@nestjs/common';
import { EntityManager } from 'typeorm';

/** Acepta tanto un EntityManager de transacción como el DataSource. */
export type Db = Pick<EntityManager, 'query'>;

@Injectable()
export class MembershipPolicyService {
  /** Bloquea la fila del tenant: serializa invitaciones, aceptaciones, reactivaciones y cambios de rol. */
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

  async requireActorRole(db: Db, tenantId: string, userId: string): Promise<string> {
    const [m] = await db.query(
      `SELECT role_id AS "roleId" FROM tenant_users
        WHERE tenant_id = $1 AND user_id = $2 AND status = 'active'`,
      [tenantId, userId],
    );
    if (!m) throw new ForbiddenException('Sin membresía activa');
    return m.roleId;
  }

  async findTenantRole(db: Db, code: string) {
    const [r] = await db.query(
      `SELECT id, code, name FROM roles WHERE code = $1 AND scope = 'tenant' AND is_active`,
      [code],
    );
    if (!r) throw new BadRequestException({ message: 'Rol inexistente', code: 'ROLE_NOT_FOUND' });
    return r as { id: string; code: string; name: string };
  }

  /** ¿Todos los permisos de targetRole están contenidos en los de actorRole? */
  async covers(db: Db, tenantId: string, actorRoleId: string, targetRoleId: string): Promise<boolean> {
    const [r] = await db.query(
      `SELECT NOT EXISTS (
         SELECT 1 FROM tenant_role_permissions($3, $2) t
          WHERE true
            AND NOT EXISTS (SELECT 1 FROM tenant_role_permissions($3, $1) a
                             WHERE a.permission_id = t.permission_id)
       ) AS ok`,
      [actorRoleId, targetRoleId, tenantId],
    );
    return r.ok;
  }

  async assertCanAssign(db: Db, tenantId: string, actorRoleId: string, targetRoleId: string) {
    if (!(await this.covers(db, tenantId, actorRoleId, targetRoleId))) {
      throw new ForbiddenException({
        message: 'No puedes asignar un rol con más permisos que los tuyos',
        code: 'ROLE_NOT_ASSIGNABLE',
      });
    }
  }

  async assertCanManage(db: Db, tenantId: string, actorRoleId: string, targetRoleId: string) {
    if (!(await this.covers(db, tenantId, actorRoleId, targetRoleId))) {
      throw new ForbiddenException({
        message: 'No puedes gestionar a un usuario con más permisos que los tuyos',
        code: 'USER_NOT_MANAGEABLE',
      });
    }
  }

  /** El tenant debe conservar siempre al menos un administrador activo. */
  async assertNotLastAdmin(db: Db, tenantId: string, userId: string) {
    const [r] = await db.query(
      `SELECT count(*)::int AS n
         FROM tenant_users tu JOIN roles r ON r.id = tu.role_id
        WHERE tu.tenant_id = $1 AND tu.status = 'active'
          AND r.code = 'tenant_admin' AND tu.user_id <> $2`,
      [tenantId, userId],
    );
    if (r.n === 0) {
      throw new ConflictException({ message: 'El tenant debe conservar al menos un administrador activo', code: 'LAST_ADMIN' });
    }
  }
}