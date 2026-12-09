import { MigrationInterface, QueryRunner } from 'typeorm';

/** Áreas y subáreas de un proyecto (`parent_id` autorreferenciado). */
export class Areas1796700000000 implements MigrationInterface {
  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE areas (
        id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        tenant_id   uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
        project_id  uuid NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
        parent_id   uuid,
        name        varchar(160) NOT NULL,
        description text,
        created_at  timestamptz NOT NULL DEFAULT now(),
        updated_at  timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT ck_areas_not_own_parent CHECK (parent_id <> id),
        CONSTRAINT uq_areas_scope UNIQUE (id, project_id, tenant_id),
        -- La subárea comparte proyecto y tenant con su área.
        CONSTRAINT fk_areas_parent FOREIGN KEY (parent_id, project_id, tenant_id)
          REFERENCES areas (id, project_id, tenant_id)
      );
      CREATE INDEX ix_areas_project ON areas (tenant_id, project_id, created_at);
      CREATE INDEX ix_areas_parent ON areas (parent_id);
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP TABLE IF EXISTS areas`);
  }
}
