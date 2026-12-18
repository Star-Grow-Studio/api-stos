import { MigrationInterface, QueryRunner } from 'typeorm';

/** Revisión y comentarios sobre las evidencias fotográficas de una asignación. */
export class EvidenceReviews1797700000000 implements MigrationInterface {
  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE evidence_reviews (
        assignment_id uuid PRIMARY KEY REFERENCES assignments(id) ON DELETE CASCADE,
        status        varchar(10) NOT NULL CHECK (status IN ('approved', 'rejected')),
        note          text,
        deadline      date,
        reviewed_by   uuid NOT NULL REFERENCES users(id),
        reviewed_at   timestamptz NOT NULL DEFAULT now()
      );
      CREATE TABLE evidence_comments (
        id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        assignment_id uuid NOT NULL REFERENCES assignments(id) ON DELETE CASCADE,
        author_id     uuid NOT NULL REFERENCES users(id),
        content       text NOT NULL,
        created_at    timestamptz NOT NULL DEFAULT now()
      );
      CREATE INDEX ix_evidence_comments ON evidence_comments (assignment_id, created_at);
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP TABLE IF EXISTS evidence_comments; DROP TABLE IF EXISTS evidence_reviews`);
  }
}
