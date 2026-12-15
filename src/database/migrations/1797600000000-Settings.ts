import { MigrationInterface, QueryRunner } from 'typeorm';

export class Settings1797600000000 implements MigrationInterface {
  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      ALTER TABLE tenant_settings
        ADD COLUMN IF NOT EXISTS operations jsonb NOT NULL DEFAULT '{}';

      ALTER TABLE tenants
        ADD COLUMN IF NOT EXISTS tax_id          varchar(40),
        ADD COLUMN IF NOT EXISTS registry_number varchar(60),
        ADD COLUMN IF NOT EXISTS phone           varchar(40),
        ADD COLUMN IF NOT EXISTS address         varchar(240),
        ADD COLUMN IF NOT EXISTS city            varchar(120);

      ALTER TABLE users
        ADD COLUMN IF NOT EXISTS phone      varchar(40),
        ADD COLUMN IF NOT EXISTS job_title  varchar(120),
        ADD COLUMN IF NOT EXISTS specialty  varchar(120),
        ADD COLUMN IF NOT EXISTS location   varchar(160),
        ADD COLUMN IF NOT EXISTS avatar_url text;
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      ALTER TABLE users
        DROP COLUMN IF EXISTS avatar_url,
        DROP COLUMN IF EXISTS location,
        DROP COLUMN IF EXISTS specialty,
        DROP COLUMN IF EXISTS job_title,
        DROP COLUMN IF EXISTS phone;
      ALTER TABLE tenants
        DROP COLUMN IF EXISTS city,
        DROP COLUMN IF EXISTS address,
        DROP COLUMN IF EXISTS phone,
        DROP COLUMN IF EXISTS registry_number,
        DROP COLUMN IF EXISTS tax_id;
      ALTER TABLE tenant_settings DROP COLUMN IF EXISTS operations;
    `);
  }
}
