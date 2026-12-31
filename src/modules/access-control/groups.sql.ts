/** Fragmentos SQL sobre los grupos de una membresía. `member` es la expresión con el id de `tenant_users`. */

export const isAdminSql = (member: string) => `EXISTS (
  SELECT 1 FROM permission_group_members gm JOIN permission_groups g ON g.id = gm.group_id
   WHERE gm.tenant_user_id = ${member} AND g.is_admin)`;

/** Nombres de sus grupos separados por coma; nulo si no tiene ninguno. */
export const groupNamesSql = (member: string) => `(
  SELECT string_agg(g.name, ', ' ORDER BY g.is_admin DESC, lower(g.name))
    FROM permission_group_members gm JOIN permission_groups g ON g.id = gm.group_id
   WHERE gm.tenant_user_id = ${member})`;

export const groupsJsonSql = (member: string) => `COALESCE((
  SELECT json_agg(json_build_object('id', g.id, 'name', g.name, 'isAdmin', g.is_admin)
                  ORDER BY g.is_admin DESC, lower(g.name))
    FROM permission_group_members gm JOIN permission_groups g ON g.id = gm.group_id
   WHERE gm.tenant_user_id = ${member}), '[]'::json)`;

export const invitationGroupNamesSql = (invitation: string) => `(
  SELECT string_agg(g.name, ', ' ORDER BY g.is_admin DESC, lower(g.name))
    FROM invitation_groups ig JOIN permission_groups g ON g.id = ig.group_id
   WHERE ig.invitation_id = ${invitation})`;

/** Quien exporta ve todos los de sus proyectos; quien consulta, los que están listos. Sobre el alias `r`. */
export const visibleReportsSql = (exports: string, reads: string) => `(
  ${exports}::uuid[] IS NULL OR r.project_id = ANY(${exports}::uuid[])
  OR (r.status = 'ready' AND (${reads}::uuid[] IS NULL OR r.project_id = ANY(${reads}::uuid[]))))`;

/** `code` es un literal del catálogo, nunca un dato del usuario. */
export const canSql = (member: string, code: string) => `EXISTS (
  SELECT 1 FROM tenant_member_permissions(${member}) mp JOIN permissions p ON p.id = mp.permission_id
   WHERE p.code = '${code}')`;
