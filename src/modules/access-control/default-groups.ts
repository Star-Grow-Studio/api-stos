import type { EntityManager } from 'typeorm';
import { ROLES, type RoleDef } from './roles.definition';

const NAMES: Record<string, string> = {
  tenant_admin: 'Administradores',
  team_lead: 'Líderes de equipo',
  employee: 'Colaboradores',
  owner: 'Responsables de proyecto',
};

/**
 * Grupos con los que arranca una empresa, tomados de los roles predefinidos. Si ya existen no los
 * toca: la empresa pudo haberlos cambiado. Devuelve el id de cada grupo por código de rol.
 */
export async function createDefaultGroups(
  tx: Pick<EntityManager, 'query'>,
  tenantId: string,
): Promise<Record<string, string>> {
  const ids: Record<string, string> = {};
  for (const role of (ROLES as readonly RoleDef[]).filter((r) => r.scope === 'tenant')) {
    const isAdmin = role.permissions === '*';
    const codes: readonly string[] = role.permissions === '*' ? [] : role.permissions;
    // «Ver todos los proyectos» no se guarda como permiso: es el alcance del grupo.
    const actions = codes.filter((code) => !code.endsWith(':access') && code !== 'projects:read-all');
    const allProjects = isAdmin || codes.includes('projects:read-all');
    const name = NAMES[role.code] ?? role.name;
    await tx.query(
      `INSERT INTO permission_groups (tenant_id, name, description, is_admin, is_default, permissions, all_projects)
       VALUES ($1, $2, $3, $4, $5, $6, $7) ON CONFLICT DO NOTHING`,
      [tenantId, name, role.description ?? 'Acceso total a la empresa', isAdmin, role.code === 'employee', actions, allProjects],
    );
    const [row] = await tx.query(
      `SELECT id FROM permission_groups WHERE tenant_id = $1 AND (lower(name) = lower($2) OR ($3 AND is_admin))`,
      [tenantId, name, isAdmin],
    );
    if (row) ids[role.code] = row.id;
  }
  if (ids.team_lead && ids.employee) {
    await tx.query(
      `INSERT INTO permission_group_assignables (group_id, target_group_id, tenant_id)
       SELECT $2, t, $1 FROM unnest($3::uuid[]) t ON CONFLICT DO NOTHING`,
      [tenantId, ids.team_lead, [ids.team_lead, ids.employee]],
    );
  }
  return ids;
}
