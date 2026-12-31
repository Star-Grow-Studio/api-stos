import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Los permisos de un grupo valen en todos los proyectos o solo en los elegidos. «Ver todos los
 * proyectos» deja de guardarse como permiso: se deduce de que el grupo alcance todos.
 */
export class GroupProjects1799520000000 implements MigrationInterface {
  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      ALTER TABLE permission_groups ADD COLUMN all_projects boolean NOT NULL DEFAULT false;
      UPDATE permission_groups SET all_projects = is_admin OR 'projects:read-all' = ANY(permissions);
      UPDATE permission_groups SET permissions = array_remove(permissions, 'projects:read-all');
      ALTER TABLE permission_groups ADD CONSTRAINT ck_permission_groups_admin_projects CHECK (all_projects OR NOT is_admin);

      ALTER TABLE projects ADD CONSTRAINT uq_projects_id_tenant UNIQUE (id, tenant_id);
      CREATE TABLE permission_group_projects (
        group_id   uuid NOT NULL,
        project_id uuid NOT NULL,
        tenant_id  uuid NOT NULL,
        PRIMARY KEY (group_id, project_id),
        FOREIGN KEY (group_id, tenant_id) REFERENCES permission_groups (id, tenant_id) ON DELETE CASCADE,
        FOREIGN KEY (project_id, tenant_id) REFERENCES projects (id, tenant_id) ON DELETE CASCADE
      );
      CREATE INDEX ix_permission_group_projects_project ON permission_group_projects (project_id);

      CREATE OR REPLACE FUNCTION tenant_member_permissions(p_member uuid)
      RETURNS TABLE (permission_id uuid) LANGUAGE sql STABLE AS $$
        WITH mine AS (
          SELECT g.is_admin, g.all_projects, g.permissions
            FROM permission_group_members m JOIN permission_groups g ON g.id = m.group_id
           WHERE m.tenant_user_id = p_member
        ), actions AS (
          SELECT p.id, p.module_id FROM permissions p
           WHERE p.scope = 'tenant' AND p.is_active AND p.type = 'action'
             AND EXISTS (SELECT 1 FROM mine
                          WHERE mine.is_admin
                             OR CASE WHEN p.code = 'projects:read-all'
                                     THEN mine.all_projects AND 'projects:read' = ANY(mine.permissions)
                                     ELSE p.code = ANY(mine.permissions) END)
        )
        SELECT id FROM actions
        UNION
        SELECT p.id FROM permissions p
         WHERE p.scope = 'tenant' AND p.is_active AND p.type = 'module_access'
           AND p.module_id IN (SELECT module_id FROM actions)
      $$;

      -- Un permiso vale en los proyectos del grupo que lo da y en los que la persona tiene asignados.
      CREATE FUNCTION tenant_member_can_on(p_member uuid, p_code text, p_project uuid)
      RETURNS boolean LANGUAGE sql STABLE AS $$
        SELECT EXISTS (
          SELECT 1 FROM permission_group_members m JOIN permission_groups g ON g.id = m.group_id
           WHERE m.tenant_user_id = p_member
             AND (g.is_admin OR (p_code = ANY(g.permissions) AND (
                   g.all_projects
                   OR EXISTS (SELECT 1 FROM permission_group_projects x
                               WHERE x.group_id = g.id AND x.project_id = p_project)
                   OR EXISTS (SELECT 1 FROM project_members pm JOIN tenant_users tu ON tu.user_id = pm.user_id
                               WHERE tu.id = p_member AND pm.project_id = p_project)))))
      $$;
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      DROP FUNCTION tenant_member_can_on(uuid, text, uuid);
      CREATE OR REPLACE FUNCTION tenant_member_permissions(p_member uuid)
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
      UPDATE permission_groups SET permissions = permissions || 'projects:read-all'::text
       WHERE all_projects AND NOT is_admin AND 'projects:read' = ANY(permissions);
      DROP TABLE permission_group_projects;
      ALTER TABLE projects DROP CONSTRAINT uq_projects_id_tenant;
      ALTER TABLE permission_groups DROP CONSTRAINT ck_permission_groups_admin_projects;
      ALTER TABLE permission_groups DROP COLUMN all_projects;
    `);
  }
}
