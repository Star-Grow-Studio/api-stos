import { MigrationInterface, QueryRunner } from 'typeorm';

/** Tareas recurrentes y el vínculo de cada asignación que generan. */
export class RecurrentTasks1797400000000 implements MigrationInterface {
  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE recurrent_tasks (
        id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        tenant_id         uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
        project_id        uuid NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
        area_id           uuid REFERENCES areas(id) ON DELETE SET NULL,
        assignee_id       uuid NOT NULL REFERENCES users(id),
        created_by        uuid NOT NULL REFERENCES users(id),
        title             varchar(180) NOT NULL,
        description       varchar(400),
        estimated_minutes integer NOT NULL CHECK (estimated_minutes BETWEEN 5 AND 10080),
        frequency         varchar(10) NOT NULL CHECK (frequency IN ('daily', 'weekly', 'monthly')),
        days_of_week      smallint[] NOT NULL DEFAULT '{}',
        day_of_month      smallint CHECK (day_of_month BETWEEN 1 AND 28),
        is_active         boolean NOT NULL DEFAULT true,
        created_at        timestamptz NOT NULL DEFAULT now(),
        updated_at        timestamptz NOT NULL DEFAULT now()
      );
      CREATE INDEX ix_recurrent_tasks_tenant ON recurrent_tasks (tenant_id);

      ALTER TABLE assignments
        ADD COLUMN recurrent_task_id uuid REFERENCES recurrent_tasks(id) ON DELETE SET NULL,
        -- Día para el que se generó; no cambia aunque se edite la fecha límite.
        ADD COLUMN occurrence_date date,
        ADD CONSTRAINT uq_assignment_occurrence UNIQUE (recurrent_task_id, occurrence_date);
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      ALTER TABLE assignments DROP CONSTRAINT uq_assignment_occurrence,
        DROP COLUMN recurrent_task_id, DROP COLUMN occurrence_date;
      DROP TABLE recurrent_tasks;
    `);
  }
}
