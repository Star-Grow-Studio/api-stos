import { MigrationInterface, QueryRunner } from 'typeorm';

/** Los cargos pasan a ser de cada proyecto, y las invitaciones guardan su seguimiento. */
export class ProjectPositionsAndInvitationTracking1798900000000 implements MigrationInterface {
  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      ALTER TABLE project_roles ADD COLUMN project_id uuid REFERENCES projects(id) ON DELETE CASCADE;
      DROP INDEX uq_project_roles_name;
      -- Cada proyecto recibe su copia: los activos y los que ya usa su equipo.
      INSERT INTO project_roles (tenant_id, project_id, name, active, position, created_at)
      SELECT p.tenant_id, p.id, r.name, r.active, r.position, r.created_at
        FROM project_roles r JOIN projects p ON p.tenant_id = r.tenant_id
       WHERE r.project_id IS NULL
         AND (r.active OR EXISTS (SELECT 1 FROM project_team m
                                   WHERE m.project_id = p.id AND m.active AND lower(m.role) = lower(r.name)));
      DELETE FROM project_roles WHERE project_id IS NULL;
      ALTER TABLE project_roles ALTER COLUMN project_id SET NOT NULL;
      CREATE UNIQUE INDEX uq_project_roles_name ON project_roles (project_id, lower(name));
      -- Un cargo que el equipo ya tiene y no estaba en la lista también se puede administrar.
      INSERT INTO project_roles (tenant_id, project_id, name)
      SELECT DISTINCT ON (project_id, lower(role)) tenant_id, project_id, role FROM project_team WHERE active
      ON CONFLICT DO NOTHING;

      -- Identifica la invitación en la imagen del correo. No sirve para aceptarla.
      ALTER TABLE invitations ADD COLUMN track_id uuid NOT NULL DEFAULT gen_random_uuid();
      CREATE UNIQUE INDEX uq_invitations_track ON invitations (track_id);

      CREATE TABLE invitation_events (
        id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        invitation_id uuid NOT NULL REFERENCES invitations(id) ON DELETE CASCADE,
        type          varchar(20) NOT NULL,
        created_at    timestamptz NOT NULL DEFAULT clock_timestamp(),
        CONSTRAINT ck_invitation_events_type CHECK (type IN ('sent', 'failed', 'opened', 'visited'))
      );
      CREATE INDEX ix_invitation_events_invitation ON invitation_events (invitation_id, created_at);
      INSERT INTO invitation_events (invitation_id, type, created_at) SELECT id, 'sent', last_sent_at FROM invitations;
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      DROP TABLE invitation_events;
      ALTER TABLE invitations DROP COLUMN track_id;
      DROP INDEX uq_project_roles_name;
      DELETE FROM project_roles r USING project_roles o
       WHERE o.tenant_id = r.tenant_id AND lower(o.name) = lower(r.name)
         AND (o.active, o.id) > (r.active, r.id);
      ALTER TABLE project_roles DROP COLUMN project_id;
      CREATE UNIQUE INDEX uq_project_roles_name ON project_roles (tenant_id, lower(name));
    `);
  }
}
