import { MigrationInterface, QueryRunner } from 'typeorm';

/** Planificación de la asignación: fecha de inicio y tiempo estimado. */
export class AssignmentPlanning1797000000000 implements MigrationInterface {
  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      ALTER TABLE assignments
        ADD start_date date,
        ADD estimated_minutes integer CHECK (estimated_minutes > 0)
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`ALTER TABLE assignments DROP COLUMN start_date, DROP COLUMN estimated_minutes`);
  }
}
