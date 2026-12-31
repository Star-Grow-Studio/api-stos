import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Grupos de permisos por empresa. Reemplazan al rol único de cada membresía: los cuatro roles de
 * fábrica pasan a ser grupos iniciales con los permisos que la empresa tenía en ese momento.
 * `role_id` queda en `tenant_users` e `invitations` como referencia histórica; ya nadie lo lee.
 */
export class PermissionGroups1799500000000 implements MigrationInterface {
  public async up(queryRunner: QueryRunner): Promise<void> {
    await this.assertNobodyLosesAccess(queryRunner);
    await queryRunner.query(`
      ALTER TABLE tenant_users ADD CONSTRAINT uq_tenant_users_id_tenant UNIQUE (id, tenant_id);
      ALTER TABLE tenant_users ALTER COLUMN role_id DROP NOT NULL;
      ALTER TABLE invitations ALTER COLUMN role_id DROP NOT NULL;

      CREATE TABLE permission_groups (
        id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        tenant_id   uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
        name        varchar(60) NOT NULL,
        description varchar(240) NOT NULL DEFAULT '',
        is_admin    boolean NOT NULL DEFAULT false,
        is_default  boolean NOT NULL DEFAULT false,
        permissions text[] NOT NULL DEFAULT '{}',
        created_at  timestamptz NOT NULL DEFAULT now(),
        updated_at  timestamptz NOT NULL DEFAULT now(),
        UNIQUE (id, tenant_id),
        CHECK (NOT (is_admin AND is_default))
      );
      CREATE UNIQUE INDEX uq_permission_groups_name ON permission_groups (tenant_id, lower(name));
      CREATE UNIQUE INDEX uq_permission_groups_admin ON permission_groups (tenant_id) WHERE is_admin;
      CREATE UNIQUE INDEX uq_permission_groups_default ON permission_groups (tenant_id) WHERE is_default;

      CREATE TABLE permission_group_members (
        group_id       uuid NOT NULL,
        tenant_user_id uuid NOT NULL,
        tenant_id      uuid NOT NULL,
        created_at     timestamptz NOT NULL DEFAULT now(),
        PRIMARY KEY (group_id, tenant_user_id),
        FOREIGN KEY (group_id, tenant_id) REFERENCES permission_groups (id, tenant_id) ON DELETE CASCADE,
        FOREIGN KEY (tenant_user_id, tenant_id) REFERENCES tenant_users (id, tenant_id) ON DELETE CASCADE
      );
      CREATE INDEX ix_permission_group_members_user ON permission_group_members (tenant_user_id);

      CREATE TABLE permission_group_assignables (
        group_id        uuid NOT NULL,
        target_group_id uuid NOT NULL,
        tenant_id       uuid NOT NULL,
        PRIMARY KEY (group_id, target_group_id),
        FOREIGN KEY (group_id, tenant_id) REFERENCES permission_groups (id, tenant_id) ON DELETE CASCADE,
        FOREIGN KEY (target_group_id, tenant_id) REFERENCES permission_groups (id, tenant_id) ON DELETE CASCADE
      );

      CREATE TABLE invitation_groups (
        invitation_id uuid NOT NULL REFERENCES invitations(id) ON DELETE CASCADE,
        group_id      uuid NOT NULL REFERENCES permission_groups(id) ON DELETE CASCADE,
        PRIMARY KEY (invitation_id, group_id)
      );
      CREATE INDEX ix_invitation_groups_group ON invitation_groups (group_id);
    `);

    // El acceso a un módulo no se guarda: se deduce de tener alguna acción en él.
    await queryRunner.query(`
      CREATE FUNCTION tenant_member_permissions(p_member uuid)
      RETURNS TABLE (permission_id uuid) LANGUAGE sql STABLE AS $$
        WITH mine AS (
          SELECT g.is_admin, g.permissions
            FROM permission_group_members m JOIN permission_groups g ON g.id = m.group_id
           WHERE m.tenant_user_id = p_member
        ), actions AS (
          SELECT p.id, p.module_id FROM permissions p
           WHERE p.scope = 'tenant' AND p.is_active AND p.type = 'action'
             AND EXISTS (SELECT 1 FROM mine WHERE mine.is_admin OR p.code = ANY(mine.permissions))
        )
        SELECT id FROM actions
        UNION
        SELECT p.id FROM permissions p
         WHERE p.scope = 'tenant' AND p.is_active AND p.type = 'module_access'
           AND p.module_id IN (SELECT module_id FROM actions)
      $$;
    `);

    await queryRunner.query(`
      CREATE TEMP TABLE group_seed ON COMMIT DROP AS
      SELECT gen_random_uuid() AS id, t.id AS tenant_id, r.id AS role_id, r.code,
             CASE r.code WHEN 'tenant_admin' THEN 'Administradores'
                         WHEN 'team_lead' THEN 'Líderes de equipo'
                         WHEN 'employee' THEN 'Colaboradores'
                         WHEN 'owner' THEN 'Responsables de proyecto' END AS name,
             CASE r.code WHEN 'tenant_admin' THEN 'Acceso total a la empresa'
                         ELSE coalesce(r.description, '') END AS description,
             CASE WHEN r.code = 'tenant_admin' THEN '{}'::text[]
                  ELSE ARRAY(SELECT p.code::text FROM tenant_role_permissions(t.id, r.id) x
                               JOIN permissions p ON p.id = x.permission_id
                              WHERE p.type = 'action' ORDER BY p.code) END AS permissions
        FROM tenants t CROSS JOIN roles r
       WHERE r.scope = 'tenant' AND r.code IN ('tenant_admin', 'team_lead', 'employee', 'owner');

      -- La pantalla Proyectos pasa a tener permiso propio; el colaborador nunca la tuvo en su menú.
      UPDATE group_seed SET permissions = permissions || 'projects:portfolio'::text
       WHERE code IN ('team_lead', 'owner') AND 'projects:read' = ANY(permissions);

      INSERT INTO permission_groups (id, tenant_id, name, description, is_admin, is_default, permissions)
      SELECT id, tenant_id, name, left(description, 240), code = 'tenant_admin', code = 'employee', permissions
        FROM group_seed;

      INSERT INTO permission_group_members (group_id, tenant_user_id, tenant_id)
      SELECT s.id, tu.id, tu.tenant_id
        FROM tenant_users tu JOIN group_seed s ON s.tenant_id = tu.tenant_id AND s.role_id = tu.role_id;

      INSERT INTO invitation_groups (invitation_id, group_id)
      SELECT i.id, s.id
        FROM invitations i JOIN group_seed s ON s.tenant_id = i.tenant_id AND s.role_id = i.role_id;

      -- Se conserva la regla anterior (a quien cabía en sus permisos) y el líder puede sumar colaboradores.
      INSERT INTO permission_group_assignables (group_id, target_group_id, tenant_id)
      SELECT a.id, b.id, a.tenant_id
        FROM group_seed a JOIN group_seed b ON b.tenant_id = a.tenant_id
       WHERE a.code <> 'tenant_admin' AND b.code <> 'tenant_admin'
         AND a.permissions && ARRAY['users:create', 'users:update', 'users:assign-role']
         AND (b.permissions <@ a.permissions OR (a.code = 'team_lead' AND b.code = 'employee'));
    `);
  }

  /**
   * Solo cuatro roles se convierten en grupo. Si alguien tiene otro que hoy le da acceso, se detiene
   * antes de cambiar nada: `scripts/check-roles-before-groups.sql` muestra cuáles son.
   */
  private async assertNobodyLosesAccess(queryRunner: QueryRunner): Promise<void> {
    const rows: { role: string; people: number }[] = await queryRunner.query(`
      SELECT r.code AS role, count(*)::int AS people
        FROM (SELECT role_id FROM tenant_users WHERE status = 'active'
              UNION ALL
              SELECT role_id FROM invitations
               WHERE accepted_at IS NULL AND revoked_at IS NULL AND expires_at > now()) x
        JOIN roles r ON r.id = x.role_id
       WHERE r.is_active AND r.code NOT IN ('tenant_admin', 'team_lead', 'employee', 'owner')
       GROUP BY r.code ORDER BY r.code
    `);
    if (rows.length) {
      const detail = rows.map(({ role, people }) => `${role} (${people})`).join(', ');
      throw new Error(`Migración detenida sin cambios: hay personas con roles que no tienen grupo equivalente: ${detail}`);
    }
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    // Lo creado con grupos no tiene rol: vuelve como administrador si lo era y, si no, como colaborador.
    await queryRunner.query(`
      UPDATE tenant_users tu SET role_id = (
        SELECT r.id FROM roles r WHERE r.code = CASE WHEN EXISTS (
          SELECT 1 FROM permission_group_members m JOIN permission_groups g ON g.id = m.group_id AND g.is_admin
           WHERE m.tenant_user_id = tu.id) THEN 'tenant_admin' ELSE 'employee' END)
       WHERE tu.role_id IS NULL;
      UPDATE invitations i SET role_id = (
        SELECT r.id FROM roles r WHERE r.code = CASE WHEN EXISTS (
          SELECT 1 FROM invitation_groups x JOIN permission_groups g ON g.id = x.group_id AND g.is_admin
           WHERE x.invitation_id = i.id) THEN 'tenant_admin' ELSE 'employee' END)
       WHERE i.role_id IS NULL;
      DROP FUNCTION tenant_member_permissions(uuid);
      DROP TABLE invitation_groups, permission_group_assignables, permission_group_members, permission_groups;
      ALTER TABLE invitations ALTER COLUMN role_id SET NOT NULL;
      ALTER TABLE tenant_users ALTER COLUMN role_id SET NOT NULL;
      ALTER TABLE tenant_users DROP CONSTRAINT uq_tenant_users_id_tenant;
    `);
  }
}
