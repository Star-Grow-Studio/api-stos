import { MigrationInterface, QueryRunner } from 'typeorm';

/** Novedades y observaciones de una asignación, con sus respuestas. */
export class AssignmentFeedback1797100000000 implements MigrationInterface {
  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE assignment_feedback (
        id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        assignment_id uuid NOT NULL REFERENCES assignments(id) ON DELETE CASCADE,
        parent_id     uuid REFERENCES assignment_feedback(id) ON DELETE CASCADE,
        author_id     uuid NOT NULL REFERENCES users(id),
        category      varchar(20) CHECK (category IN ('novedad', 'acceso', 'comentario')),
        comment       text NOT NULL,
        created_at    timestamptz NOT NULL DEFAULT now(),
        -- Las publicaciones tienen tipo; las respuestas no.
        CONSTRAINT ck_assignment_feedback_kind CHECK ((parent_id IS NULL) = (category IS NOT NULL))
      );
      CREATE INDEX ix_assignment_feedback ON assignment_feedback (assignment_id, created_at);
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP TABLE IF EXISTS assignment_feedback`);
  }
}
