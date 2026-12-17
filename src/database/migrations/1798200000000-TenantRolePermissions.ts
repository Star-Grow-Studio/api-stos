import { MigrationInterface, QueryRunner } from 'typeorm';

/** Permisos efectivos de un rol en una empresa: los que ella haya definido o, si no, los del catálogo. */
export class TenantRolePermissions1798200000000 implements MigrationInterface {
  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE FUNCTION tenant_role_permissions(p_tenant uuid, p_role uuid)
      RETURNS TABLE (permission_id uuid) LANGUAGE sql STABLE AS $$
        WITH custom AS (
          SELECT ts.role_permissions -> r.code AS codes
            FROM roles r LEFT JOIN tenant_settings ts ON ts.tenant_id = p_tenant
           WHERE r.id = p_role AND r.code <> 'tenant_admin'
        )
        SELECT p.id FROM custom c JOIN permissions p ON c.codes ? p.code AND p.scope = 'tenant'
        UNION ALL
        SELECT rp.permission_id FROM role_permissions rp
         WHERE rp.role_id = p_role AND NOT EXISTS (SELECT 1 FROM custom WHERE codes IS NOT NULL)
      $$;
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP FUNCTION tenant_role_permissions(uuid, uuid)`);
  }
}
