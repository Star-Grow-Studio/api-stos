import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * El avance pasa a calcularse con el trabajo hecho: `NULL` = automático, un número = escrito a mano.
 * Un 0 era el valor inicial que nadie había tocado; lo demás lo escribió alguien y se conserva.
 */
export class AutomaticProgress1799540000000 implements MigrationInterface {
  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      ALTER TABLE projects ALTER COLUMN progress DROP NOT NULL, ALTER COLUMN progress DROP DEFAULT;
      UPDATE projects SET progress = NULL WHERE progress = 0;
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      UPDATE projects SET progress = 0 WHERE progress IS NULL;
      ALTER TABLE projects ALTER COLUMN progress SET DEFAULT 0, ALTER COLUMN progress SET NOT NULL;
    `);
  }
}
