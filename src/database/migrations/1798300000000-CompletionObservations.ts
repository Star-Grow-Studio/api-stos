import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Cierre con observaciones obligatorias:
 * - `assignment_feedback` admite la categoría `finalizacion` (la constancia que
 *   escribe el colaborador al finalizar).
 * - `tenant_settings.quick_comments` guarda los comentarios rápidos que el
 *   superadmin configura por empresa para ese cierre.
 */
export class CompletionObservations1798300000000 implements MigrationInterface {
  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE assignment_feedback DROP CONSTRAINT assignment_feedback_category_check`,
    );
    await queryRunner.query(`
      ALTER TABLE assignment_feedback
        ADD CONSTRAINT assignment_feedback_category_check
        CHECK (category IN ('novedad', 'acceso', 'comentario', 'finalizacion'))
    `);
    await queryRunner.query(`
      ALTER TABLE tenant_settings
        ADD COLUMN quick_comments jsonb NOT NULL DEFAULT '[]'
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE tenant_settings DROP COLUMN IF EXISTS quick_comments`,
    );
    await queryRunner.query(
      `ALTER TABLE assignment_feedback DROP CONSTRAINT assignment_feedback_category_check`,
    );
    await queryRunner.query(`
      ALTER TABLE assignment_feedback
        ADD CONSTRAINT assignment_feedback_category_check
        CHECK (category IN ('novedad', 'acceso', 'comentario'))
    `);
  }
}
