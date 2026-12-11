import { MigrationInterface, QueryRunner } from 'typeorm';

/** Marca el aviso de subsanación vencida para enviarlo una sola vez. */
export class CorrectiveReminder1797300000000 implements MigrationInterface {
  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`ALTER TABLE assignment_non_compliances ADD COLUMN reminded_at timestamptz`);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`ALTER TABLE assignment_non_compliances DROP COLUMN reminded_at`);
  }
}
