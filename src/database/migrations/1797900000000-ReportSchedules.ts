import { MigrationInterface, QueryRunner } from 'typeorm';

/** Informes programados: cuáles salieron solos y qué periodos ya se generaron. */
export class ReportSchedules1797900000000 implements MigrationInterface {
  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      ALTER TABLE reports ADD COLUMN scheduled boolean NOT NULL DEFAULT false;

      -- Aparte de los informes, para que borrar uno no lo vuelva a generar.
      CREATE TABLE report_schedule_runs (
        tenant_id  uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
        run_key    varchar(120) NOT NULL,
        created_at timestamptz NOT NULL DEFAULT now(),
        PRIMARY KEY (tenant_id, run_key)
      );
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      DROP TABLE IF EXISTS report_schedule_runs;
      ALTER TABLE reports DROP COLUMN IF EXISTS scheduled;
    `);
  }
}
