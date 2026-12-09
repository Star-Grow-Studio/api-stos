import { MigrationInterface, QueryRunner } from 'typeorm';

/** Usuarios (responsables y colaboradores) asignados a un proyecto. */
export class ProjectMembers1796800000000 implements MigrationInterface {
  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE project_members (
        project_id uuid NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
        user_id    uuid NOT NULL,
        tenant_id  uuid NOT NULL,
        created_at timestamptz NOT NULL DEFAULT now(),
        PRIMARY KEY (project_id, user_id),
        -- Solo miembros del mismo tenant.
        CONSTRAINT fk_project_members_membership FOREIGN KEY (tenant_id, user_id)
          REFERENCES tenant_users (tenant_id, user_id) ON DELETE CASCADE
      );
      CREATE INDEX ix_project_members_user ON project_members (user_id, project_id);
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP TABLE IF EXISTS project_members`);
  }
}
