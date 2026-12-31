import { MigrationInterface, QueryRunner } from 'typeorm';

/** Proyectos a los que se incorporará una persona invitada cuando acepte. */
export class ProjectInvitations1798800000000 implements MigrationInterface {
  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE project_invitations (
        invitation_id  uuid NOT NULL REFERENCES invitations(id) ON DELETE CASCADE,
        project_id     uuid NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
        role           varchar(80) NOT NULL,
        -- La invitación a la empresa nació en un proyecto: si se retira del último, se anula.
        from_project   boolean NOT NULL,
        created_at     timestamptz NOT NULL DEFAULT now(),
        PRIMARY KEY (invitation_id, project_id)
      );
      CREATE INDEX ix_project_invitations_project ON project_invitations (project_id);
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP TABLE IF EXISTS project_invitations`);
  }
}
