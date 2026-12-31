import { ForbiddenException, Injectable } from '@nestjs/common';
import { DataSource, EntityManager } from 'typeorm';
import { AuthUser } from '../../common/auth/auth-user';
import { tenantOf } from '../../common/auth/tenant-of';
import { gives, includes, reachOf, union, type Grants, type Reach } from './project-reach';

export interface EffectiveAccess {
  permissions: string[]; // grupos ∩ plan (los :access solo si el plan incluye el módulo)
  modules: string[];     // códigos de módulos incluidos en el plan del tenant
}

// Permisos efectivos con caché
@Injectable()
export class AccessService {
  private readonly cache = new Map<string, { value: EffectiveAccess | null; expiresAt: number }>();
  private readonly TTL_MS = 60_000;

  constructor(private readonly dataSource: DataSource) {}

  async getAccess(user: AuthUser): Promise<EffectiveAccess | null> {
    if (user.ctx === 'none') return null;

    const key = `${user.userId}|${user.ctx}|${user.tenantId ?? ''}`;
    const hit = this.cache.get(key);
    if (hit && hit.expiresAt > Date.now()) return hit.value;

    const value =
      user.ctx === 'platform'
        ? await this.loadPlatform(user.userId)
        : await this.loadTenant(user.userId, user.tenantId!);

    if (this.cache.size > 10_000) this.cache.clear(); // tope simple; con Redis ya no hace falta
    this.cache.set(key, { value, expiresAt: Date.now() + this.TTL_MS });
    return value;
  }

  // ---- Alcance por proyecto. Sin caché: cambia también al asignar un proyecto. ----
  async grants(user: AuthUser, db: Pick<EntityManager, 'query'> = this.dataSource): Promise<Grants> {
    const [row] = await db.query(
      `SELECT coalesce((SELECT json_agg(json_build_object(
                  'isAdmin', g.is_admin, 'allProjects', g.all_projects, 'permissions', g.permissions,
                  'projectIds', ARRAY(SELECT x.project_id FROM permission_group_projects x WHERE x.group_id = g.id)))
                  FROM permission_group_members m JOIN permission_groups g ON g.id = m.group_id
                 WHERE m.tenant_user_id = tu.id), '[]') AS groups,
              ARRAY(SELECT pm.project_id FROM project_members pm
                     WHERE pm.tenant_id = tu.tenant_id AND pm.user_id = tu.user_id) AS assigned
         FROM tenant_users tu
        WHERE tu.tenant_id = $1 AND tu.user_id = $2 AND tu.status = 'active'`,
      [tenantOf(user), user.userId],
    );
    return row ?? { groups: [], assigned: [] };
  }

  /** Proyectos en los que tiene el permiso. */
  async reach(user: AuthUser, code: string): Promise<Reach> {
    return reachOf(await this.grants(user), (group) => gives(group, code));
  }

  /** Proyectos que puede consultar: también aquellos en los que tiene trabajo. */
  async visibleProjects(user: AuthUser): Promise<Reach> {
    const reach = await this.reach(user, 'projects:read');
    if (reach === null) return null;
    const own: { id: string }[] = await this.dataSource.query(
      `SELECT DISTINCT project_id AS id FROM assignments
        WHERE tenant_id = $1 AND assignee_id = $2 AND status <> 'cancelled'`,
      [tenantOf(user), user.userId],
    );
    return union(reach, own.map(({ id }) => id));
  }

  /** Para cada proyecto, las acciones de un módulo que puede hacer en él. */
  async actionsBy(user: AuthUser, module: string): Promise<(projectId: string | null) => string[]> {
    const [access, grants] = await Promise.all([this.getAccess(user), this.grants(user)]);
    const actions = (access?.permissions ?? [])
      .filter((code) => code.startsWith(`${module}:`))
      .map((code) => ({ code, reach: reachOf(grants, (group) => gives(group, code)) }));
    return (projectId) => actions.filter(({ reach }) => includes(reach, projectId)).map(({ code }) => code);
  }

  async assertCanOn(user: AuthUser, code: string, projectId: string): Promise<void> {
    if (!includes(await this.reach(user, code), projectId)) {
      throw new ForbiddenException({
        message: 'Tu grupo no te permite hacer esto en este proyecto',
        code: 'PROJECT_OUT_OF_REACH',
      });
    }
  }

  // ---- Invalidación: llamar cuando cambie un grupo, un plan, un estado, etc. ----
  invalidateUser(userId: string) {
    for (const k of this.cache.keys()) if (k.startsWith(`${userId}|`)) this.cache.delete(k);
  }
  invalidateTenant(tenantId: string) {
    for (const k of this.cache.keys()) if (k.endsWith(`|${tenantId}`)) this.cache.delete(k);
  }
  invalidateAll() {
    this.cache.clear();
  }

  // ---- Consultas ----
  private async loadTenant(userId: string, tenantId: string): Promise<EffectiveAccess | null> {
    const [membership] = await this.dataSource.query(
      `SELECT t.plan_id AS "planId", tu.id AS "memberId"
         FROM tenant_users tu
         JOIN users u   ON u.id = tu.user_id AND u.status = 'active'
         JOIN tenants t ON t.id = tu.tenant_id AND t.status = 'active'
        WHERE tu.user_id = $1 AND tu.tenant_id = $2 AND tu.status = 'active'`,
      [userId, tenantId],
    );
    if (!membership) return null;

    const [modules, permissions] = await Promise.all([
      this.dataSource.query(
        `SELECT m.code
           FROM plan_modules pm JOIN modules m ON m.id = pm.module_id AND m.is_active
          WHERE pm.plan_id = $1`,
        [membership.planId],
      ),
      this.dataSource.query(
        `SELECT DISTINCT p.code
           FROM tenant_member_permissions($1) rp
           JOIN permissions p ON p.id = rp.permission_id AND p.is_active AND p.scope = 'tenant'
          WHERE (
              p.type = 'action'
              OR EXISTS (SELECT 1 FROM plan_modules pm
                          WHERE pm.plan_id = $2 AND pm.module_id = p.module_id)
            )`,
        [membership.memberId, membership.planId],
      ),
    ]);

    return {
      permissions: permissions.map((r: { code: string }) => r.code),
      modules: modules.map((r: { code: string }) => r.code),
    };
  }

  private async loadPlatform(userId: string): Promise<EffectiveAccess | null> {
    const rows = await this.dataSource.query(
      `SELECT DISTINCT p.code
         FROM platform_admins pa
         JOIN users u ON u.id = pa.user_id AND u.status = 'active'
         JOIN roles r ON r.id = pa.role_id AND r.is_active
         JOIN role_permissions rp ON rp.role_id = r.id
         JOIN permissions p ON p.id = rp.permission_id AND p.is_active AND p.scope = 'platform'
        WHERE pa.user_id = $1`,
      [userId],
    );
    if (!rows.length) return null;
    return { permissions: rows.map((r: { code: string }) => r.code), modules: [] };
  }
}