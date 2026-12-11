import { MigrationInterface, QueryRunner } from 'typeorm';

/** Incumplimientos (manuales o por plazo vencido) y reaperturas de asignaciones. */
export class AssignmentNonCompliance1797200000000 implements MigrationInterface {
  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE assignment_non_compliances (
        id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        assignment_id     uuid NOT NULL REFERENCES assignments(id) ON DELETE CASCADE,
        title             varchar(200) NOT NULL,
        description       text NOT NULL,
        type              varchar(20) NOT NULL
                          CHECK (type IN ('plazo', 'calidad', 'seguridad', 'materiales', 'otro')),
        severity          varchar(10) NOT NULL CHECK (severity IN ('baja', 'media', 'alta', 'critica')),
        corrective_action text,
        due_date          date,
        -- Sin autor = detectado por la tarea programada.
        reported_by       uuid REFERENCES users(id),
        -- Fecha límite que se incumplió; solo en los automáticos, para no repetirlos.
        missed_due_date   date,
        detected_at       timestamptz NOT NULL DEFAULT now(),
        resolved_at       timestamptz,
        CONSTRAINT uq_non_compliance_missed UNIQUE (assignment_id, missed_due_date)
      );
      CREATE INDEX ix_non_compliance_assignment ON assignment_non_compliances (assignment_id);

      CREATE TABLE assignment_reopenings (
        id                    uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        assignment_id         uuid NOT NULL REFERENCES assignments(id) ON DELETE CASCADE,
        reason                text NOT NULL,
        previous_due_date     date NOT NULL,
        new_due_date          date NOT NULL,
        previous_completed_at timestamptz,
        reopened_by           uuid NOT NULL REFERENCES users(id),
        created_at            timestamptz NOT NULL DEFAULT now()
      );
      CREATE INDEX ix_reopenings_assignment ON assignment_reopenings (assignment_id);
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP TABLE IF EXISTS assignment_reopenings, assignment_non_compliances`);
  }
}
