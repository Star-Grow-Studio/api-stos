import { MigrationInterface, QueryRunner } from 'typeorm';

/** Las evidencias aprobadas al completar no tienen un revisor. */
export class AutoEvidenceApproval1798000000000 implements MigrationInterface {
  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`ALTER TABLE evidence_reviews ALTER COLUMN reviewed_by DROP NOT NULL`);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      DELETE FROM evidence_reviews WHERE reviewed_by IS NULL;
      ALTER TABLE evidence_reviews ALTER COLUMN reviewed_by SET NOT NULL;
    `);
  }
}
