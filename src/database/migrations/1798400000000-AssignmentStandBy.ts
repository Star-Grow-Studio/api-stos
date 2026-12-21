import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Estado de espera por incumplimiento: una asignación marcada como no cumplida
 * queda en `stand_by` (pausada) hasta que un supervisor la reanude.
 */
export class AssignmentStandBy1798400000000 implements MigrationInterface {
  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`ALTER TABLE assignments DROP CONSTRAINT assignments_status_check`);
    await queryRunner.query(`
      ALTER TABLE assignments
        ADD CONSTRAINT assignments_status_check
        CHECK (status IN ('pending', 'in_progress', 'completed', 'cancelled', 'stand_by'))
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    // Las asignaciones que quedaron en espera vuelven al punto previo del ciclo.
    await queryRunner.query(
      `UPDATE assignments
          SET status = CASE WHEN started_at IS NULL THEN 'pending' ELSE 'in_progress' END
        WHERE status = 'stand_by'`,
    );
    await queryRunner.query(`ALTER TABLE assignments DROP CONSTRAINT assignments_status_check`);
    await queryRunner.query(`
      ALTER TABLE assignments
        ADD CONSTRAINT assignments_status_check
        CHECK (status IN ('pending', 'in_progress', 'completed', 'cancelled'))
    `);
  }
}
