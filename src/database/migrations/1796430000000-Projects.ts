import { MigrationInterface, QueryRunner } from 'typeorm';

export class Projects1796430000000 implements MigrationInterface {
  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE projects (
        id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        tenant_id   uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
        code        varchar(50) NOT NULL,
        name        varchar(200) NOT NULL,
        client      varchar(200) NOT NULL,
        owner       varchar(200) NOT NULL,
        status      varchar(20) NOT NULL DEFAULT 'in_progress'
                    CHECK (status IN ('in_progress', 'completed', 'not_started', 'cancelled')),
        progress    int NOT NULL DEFAULT 0 CHECK (progress BETWEEN 0 AND 100),
        start_date  date NOT NULL,
        end_date    date NOT NULL,
        description text,
        archived_at timestamptz,
        created_at  timestamptz NOT NULL DEFAULT now(),
        updated_at  timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT ck_projects_date_range CHECK (end_date >= start_date),
        CONSTRAINT uq_projects_tenant_code UNIQUE (tenant_id, code)
      );

      CREATE INDEX ix_projects_tenant_status_name
        ON projects (tenant_id, status, lower(name))
        WHERE archived_at IS NULL;
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      DROP INDEX IF EXISTS ix_projects_tenant_status_name;
      DROP TABLE IF EXISTS projects;
    `);
  }
}
