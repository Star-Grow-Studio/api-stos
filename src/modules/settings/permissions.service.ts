import { BadRequestException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { DataSource } from 'typeorm';

import type { AuthUser } from '../../common/auth/auth-user';
import { tenantOf } from '../../common/auth/tenant-of';
import { AccessService } from '../access-control/access.service';
import { AuditService } from '../audit/audit.service';

interface PermissionRow {
  module: string;
  moduleName: string;
  description: string | null;
  code: string;
  name: string;
  type: 'module_access' | 'action';
}

/** El administrador siempre lo puede todo: así nadie deja a la empresa sin acceso. */
const LOCKED_ROLE = 'tenant_admin';

/** Qué puede hacer cada rol en esta empresa. */
@Injectable()
export class PermissionsService {
  constructor(
    private readonly dataSource: DataSource,
    private readonly access: AccessService,
    private readonly audit: AuditService,
  ) {}

  async matrix(user: AuthUser) {
    const tenantId = tenantOf(user);
    const permissions = await this.catalog();
    const roles: { code: string; name: string; custom: boolean; permissions: string[] }[] =
      await this.dataSource.query(
        `SELECT r.code, r.name, COALESCE(ts.role_permissions ? r.code, false) AS custom,
                ARRAY(SELECT p.code FROM tenant_role_permissions($1, r.id) t
                        JOIN permissions p ON p.id = t.permission_id AND p.is_active) AS permissions
           FROM roles r LEFT JOIN tenant_settings ts ON ts.tenant_id = $1
          WHERE r.scope = 'tenant' AND r.is_active
          ORDER BY array_position(ARRAY['tenant_admin','team_lead','employee','owner']::text[], r.code::text)`,
        [tenantId],
      );
    const modules = [...new Set(permissions.map((p) => p.module))].map((code) => {
      const own = permissions.filter((p) => p.module === code);
      return {
        code,
        name: own[0]!.moduleName,
        description: own[0]!.description ?? '',
        // El acceso al módulo se deduce de tener alguna acción en él.
        permissions: own.filter((p) => p.type === 'action').map((p) => ({ code: p.code, name: p.name })),
      };
    });
    return {
      modules: modules.filter((m) => m.permissions.length),
      roles: roles.map((r) => ({ ...r, editable: r.code !== LOCKED_ROLE })),
    };
  }

  /** `codes` nulo vuelve a los permisos de fábrica del rol. */
  async save(user: AuthUser, roleCode: string, codes: string[] | null, ip: string | null) {
    const tenantId = tenantOf(user);
    await this.assertAdmin(tenantId, user.userId);
    const [role] = await this.dataSource.query(
      `SELECT code FROM roles WHERE code = $1 AND scope = 'tenant' AND is_active`,
      [roleCode],
    );
    if (!role) throw new NotFoundException('Rol inexistente');
    if (roleCode === LOCKED_ROLE) throw new BadRequestException('El administrador conserva todos los permisos');

    let stored: string[] | null = null;
    if (codes) {
      const catalog = await this.catalog();
      const actions = catalog.filter((p) => p.type === 'action' && codes.includes(p.code));
      if (actions.length !== new Set(codes.filter((c) => !c.endsWith(':access'))).size) {
        throw new BadRequestException('Hay permisos que no existen');
      }
      const modules = new Set(actions.map((p) => p.module));
      const gates = catalog.filter((p) => p.type === 'module_access' && modules.has(p.module));
      stored = [...gates, ...actions].map((p) => p.code);
    }

    await this.dataSource.transaction(async (tx) => {
      await tx.query(
        `UPDATE tenant_settings
            SET role_permissions = CASE WHEN $3::jsonb IS NULL THEN role_permissions - $2::text
                                        ELSE jsonb_set(role_permissions, ARRAY[$2::text], $3::jsonb) END
          WHERE tenant_id = $1`,
        [tenantId, roleCode, stored && JSON.stringify(stored)],
      );
      await this.audit.log(
        {
          tenantId,
          actorId: user.userId,
          action: 'role.permissions_updated',
          entityType: 'tenant',
          entityId: tenantId,
          ip,
        },
        tx,
      );
    });
    this.access.invalidateTenant(tenantId);
    return this.matrix(user);
  }

  private catalog(): Promise<PermissionRow[]> {
    return this.dataSource.query(
      `SELECT m.code AS module, m.name AS "moduleName", m.description, p.code, p.name, p.type
         FROM permissions p JOIN modules m ON m.id = p.module_id AND m.is_active
        WHERE p.is_active AND p.scope = 'tenant'
        ORDER BY m.name, p.code`,
    );
  }

  private async assertAdmin(tenantId: string, userId: string) {
    const [row] = await this.dataSource.query(
      `SELECT 1 FROM tenant_users tu JOIN roles r ON r.id = tu.role_id
        WHERE tu.tenant_id = $1 AND tu.user_id = $2 AND tu.status = 'active' AND r.code = $3`,
      [tenantId, userId, LOCKED_ROLE],
    );
    if (!row) throw new ForbiddenException('Solo un administrador cambia los permisos');
  }
}
