import { MigrationInterface, QueryRunner } from 'typeorm';

/** Equipo, tareas y actividad de cada proyecto, y los tipos de colaborador de la empresa. */
export class ProjectWork1798700000000 implements MigrationInterface {
  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE project_roles (
        id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        tenant_id  uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
        name       varchar(80) NOT NULL,
        active     boolean NOT NULL DEFAULT true,
        position   int NOT NULL DEFAULT 1000,
        created_at timestamptz NOT NULL DEFAULT now()
      );
      CREATE UNIQUE INDEX uq_project_roles_name ON project_roles (tenant_id, lower(name));

      CREATE TABLE project_team (
        id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        tenant_id  uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
        project_id uuid NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
        -- Sin usuario: persona externa, sin cuenta en la plataforma.
        user_id    uuid REFERENCES users(id) ON DELETE SET NULL,
        name       varchar(160) NOT NULL,
        role       varchar(80) NOT NULL,
        -- Quien sale del equipo se conserva: sus tareas siguen diciendo de quién son.
        active     boolean NOT NULL DEFAULT true,
        created_at timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT uq_project_team_scope UNIQUE (id, project_id)
      );
      CREATE UNIQUE INDEX uq_project_team_user ON project_team (project_id, user_id) WHERE user_id IS NOT NULL;
      CREATE INDEX ix_project_team_project ON project_team (project_id, created_at);

      CREATE TABLE project_tasks (
        id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        tenant_id         uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
        project_id        uuid NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
        member_id         uuid,
        area_id           uuid REFERENCES areas(id) ON DELETE SET NULL,
        name              varchar(180) NOT NULL,
        description       text,
        due_date          date NOT NULL,
        status            varchar(20) NOT NULL DEFAULT 'pending',
        priority          varchar(10) NOT NULL DEFAULT 'medium',
        estimated_minutes int,
        created_by        uuid REFERENCES users(id) ON DELETE SET NULL,
        created_at        timestamptz NOT NULL DEFAULT now(),
        updated_at        timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT ck_project_tasks_status CHECK (status IN ('pending', 'in_progress', 'completed')),
        CONSTRAINT ck_project_tasks_priority CHECK (priority IN ('low', 'medium', 'high')),
        CONSTRAINT fk_project_tasks_member FOREIGN KEY (member_id, project_id)
          REFERENCES project_team (id, project_id) DEFERRABLE INITIALLY DEFERRED
      );
      CREATE INDEX ix_project_tasks_project ON project_tasks (project_id, created_at DESC);
      CREATE INDEX ix_project_tasks_member ON project_tasks (member_id);
      CREATE INDEX ix_project_tasks_area ON project_tasks (area_id);

      CREATE TABLE project_activity (
        id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        tenant_id  uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
        project_id uuid NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
        actor_id   uuid REFERENCES users(id) ON DELETE SET NULL,
        type       varchar(20) NOT NULL,
        title      varchar(300) NOT NULL,
        detail     varchar(500) NOT NULL DEFAULT '',
        count      int NOT NULL DEFAULT 1,
        created_at timestamptz NOT NULL DEFAULT clock_timestamp()
      );
      CREATE INDEX ix_project_activity_project ON project_activity (project_id, created_at DESC);
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP TABLE IF EXISTS project_activity, project_tasks, project_team, project_roles`);
  }
}
