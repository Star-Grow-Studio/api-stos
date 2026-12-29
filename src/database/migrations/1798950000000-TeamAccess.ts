import { MigrationInterface, QueryRunner } from 'typeorm';

/** Quien está en el equipo de un proyecto puede verlo: se da el acceso a los que ya estaban. */
export class TeamAccess1798950000000 implements MigrationInterface {
  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      INSERT INTO project_members (project_id, user_id, tenant_id)
      SELECT t.project_id, t.user_id, t.tenant_id
        FROM project_team t JOIN tenant_users tu ON tu.tenant_id = t.tenant_id AND tu.user_id = t.user_id
       WHERE t.active
      ON CONFLICT (project_id, user_id) DO NOTHING;
    `);
  }

  /** No se retira ningún acceso: no se distingue el que ya existía. */
  async down(): Promise<void> {}
}
