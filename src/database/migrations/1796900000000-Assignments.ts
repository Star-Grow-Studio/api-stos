import { MigrationInterface, QueryRunner } from 'typeorm';

/** Georreferencia de proyectos, asignaciones con sus tareas y suscripciones push. */
export class Assignments1796900000000 implements MigrationInterface {
  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      ALTER TABLE projects
        ADD latitude double precision,
        ADD longitude double precision,
        ADD geofence_radius_m integer NOT NULL DEFAULT 150,
        ADD CONSTRAINT ck_projects_location CHECK (
          (latitude IS NULL) = (longitude IS NULL)
          AND latitude BETWEEN -90 AND 90 AND longitude BETWEEN -180 AND 180
        ),
        ADD CONSTRAINT ck_projects_radius CHECK (geofence_radius_m BETWEEN 50 AND 1000);

      CREATE TABLE assignments (
        id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        tenant_id    uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
        project_id   uuid NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
        area_id      uuid REFERENCES areas(id) ON DELETE SET NULL,
        assignee_id  uuid NOT NULL,
        created_by   uuid NOT NULL REFERENCES users(id),
        number       integer NOT NULL,
        title        varchar(200) NOT NULL,
        description  text,
        priority     varchar(10) NOT NULL CHECK (priority IN ('Alta', 'Media', 'Baja')),
        status       varchar(20) NOT NULL DEFAULT 'pending'
                     CHECK (status IN ('pending', 'in_progress', 'completed', 'cancelled')),
        due_date     date NOT NULL,
        started_at   timestamptz,
        completed_at timestamptz,
        created_at   timestamptz NOT NULL DEFAULT now(),
        updated_at   timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT uq_assignments_number UNIQUE (tenant_id, number),
        CONSTRAINT fk_assignments_assignee FOREIGN KEY (tenant_id, assignee_id)
          REFERENCES tenant_users (tenant_id, user_id) ON DELETE CASCADE
      );
      CREATE INDEX ix_assignments_assignee ON assignments (assignee_id, project_id);
      CREATE INDEX ix_assignments_project ON assignments (tenant_id, project_id);

      CREATE TABLE assignment_tasks (
        id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        assignment_id uuid NOT NULL REFERENCES assignments(id) ON DELETE CASCADE,
        title         varchar(200) NOT NULL,
        position      integer NOT NULL,
        completed_at  timestamptz
      );
      CREATE INDEX ix_assignment_tasks ON assignment_tasks (assignment_id, position);

      CREATE TABLE push_subscriptions (
        endpoint   text PRIMARY KEY,
        user_id    uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        p256dh     text NOT NULL,
        auth       text NOT NULL,
        created_at timestamptz NOT NULL DEFAULT now()
      );
      CREATE INDEX ix_push_subscriptions_user ON push_subscriptions (user_id);
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      DROP TABLE IF EXISTS push_subscriptions, assignment_tasks, assignments;
      ALTER TABLE projects DROP COLUMN latitude, DROP COLUMN longitude, DROP COLUMN geofence_radius_m;
    `);
  }
}
