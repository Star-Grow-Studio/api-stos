import { MigrationInterface, QueryRunner } from 'typeorm';

export class TenantProfileAndBranding1796350000000 implements MigrationInterface {
  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      ALTER TABLE tenants
        ADD COLUMN IF NOT EXISTS legal_name        varchar(240),
        ADD COLUMN IF NOT EXISTS contact_email     citext,
        ADD COLUMN IF NOT EXISTS sector            varchar(40) NOT NULL DEFAULT 'servicios',
        ADD COLUMN IF NOT EXISTS subdomain         varchar(100),
        ADD COLUMN IF NOT EXISTS custom_domain     varchar(255),
        ADD COLUMN IF NOT EXISTS limits_override   jsonb NOT NULL DEFAULT '{}',
        ADD COLUMN IF NOT EXISTS feature_overrides jsonb NOT NULL DEFAULT '{}';

      UPDATE tenants SET subdomain = slug WHERE subdomain IS NULL;

      CREATE UNIQUE INDEX IF NOT EXISTS ux_tenants_subdomain
        ON tenants (lower(subdomain)) WHERE subdomain IS NOT NULL;

      CREATE UNIQUE INDEX IF NOT EXISTS ux_tenants_custom_domain
        ON tenants (lower(custom_domain)) WHERE custom_domain IS NOT NULL;

      CREATE INDEX IF NOT EXISTS ix_tenants_status_created
        ON tenants (status, created_at DESC, id);

      CREATE INDEX IF NOT EXISTS ix_tenant_users_tenant_active
        ON tenant_users (tenant_id) WHERE status = 'active';

      ALTER TABLE tenant_settings
        ADD COLUMN IF NOT EXISTS favicon_url   text,
        ADD COLUMN IF NOT EXISTS success_color varchar(7),
        ADD COLUMN IF NOT EXISTS warning_color varchar(7),
        ADD COLUMN IF NOT EXISTS danger_color  varchar(7),
        ADD COLUMN IF NOT EXISTS border_radius varchar(20) NOT NULL DEFAULT '0.75rem',
        ADD COLUMN IF NOT EXISTS theme_mode    varchar(10) NOT NULL DEFAULT 'system';
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      ALTER TABLE tenant_settings
        DROP COLUMN IF EXISTS theme_mode,
        DROP COLUMN IF EXISTS border_radius,
        DROP COLUMN IF EXISTS danger_color,
        DROP COLUMN IF EXISTS warning_color,
        DROP COLUMN IF EXISTS success_color,
        DROP COLUMN IF EXISTS favicon_url;

      DROP INDEX IF EXISTS ix_tenant_users_tenant_active;
      DROP INDEX IF EXISTS ix_tenants_status_created;
      DROP INDEX IF EXISTS ux_tenants_custom_domain;
      DROP INDEX IF EXISTS ux_tenants_subdomain;

      ALTER TABLE tenants
        DROP COLUMN IF EXISTS feature_overrides,
        DROP COLUMN IF EXISTS limits_override,
        DROP COLUMN IF EXISTS custom_domain,
        DROP COLUMN IF EXISTS subdomain,
        DROP COLUMN IF EXISTS sector,
        DROP COLUMN IF EXISTS contact_email,
        DROP COLUMN IF EXISTS legal_name;
    `);
  }
}
