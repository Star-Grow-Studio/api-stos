import { MigrationInterface, QueryRunner } from 'typeorm';

/** Informes generados (con los datos del momento) y sus opciones por empresa. */
export class Reports1797800000000 implements MigrationInterface {
  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      ALTER TABLE tenant_settings ADD COLUMN IF NOT EXISTS reports jsonb NOT NULL DEFAULT '{}';

      CREATE TABLE reports (
        id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        tenant_id      uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
        -- Sin proyecto = consolidado de todos.
        project_id     uuid REFERENCES projects(id) ON DELETE CASCADE,
        title          varchar(200) NOT NULL,
        type           varchar(30) NOT NULL
                       CHECK (type IN ('weekly_progress', 'monthly_executive', 'quality_audit', 'evidence_summary')),
        format         varchar(10) NOT NULL CHECK (format IN ('PDF', 'EXCEL')),
        period_start   date NOT NULL,
        period_end     date NOT NULL,
        status         varchar(12) NOT NULL DEFAULT 'generating' CHECK (status IN ('generating', 'ready', 'error')),
        data           jsonb,
        file_size      integer NOT NULL DEFAULT 0,
        download_count integer NOT NULL DEFAULT 0,
        created_by     uuid NOT NULL REFERENCES users(id),
        created_at     timestamptz NOT NULL DEFAULT now()
      );
      CREATE INDEX ix_reports_tenant ON reports (tenant_id, created_at DESC);
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      DROP TABLE IF EXISTS reports;
      ALTER TABLE tenant_settings DROP COLUMN IF EXISTS reports;
    `);
  }
}
