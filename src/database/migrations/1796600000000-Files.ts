import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Archivos genéricos (fotos, documentos…) vinculados a cualquier entidad mediante
 * `entity_type` + `entity_id`, el mismo patrón polimórfico de `notifications`.
 * No reemplaza a `evidences` ni a `feedback_attachments`: se añade sin tocarlas.
 */
export class Files1796600000000 implements MigrationInterface {
  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE files (
        id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        tenant_id       uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
        entity_type     varchar(50) NOT NULL,
        entity_id       uuid NOT NULL,
        collection      varchar(50) NOT NULL,
        uploaded_by     uuid NOT NULL REFERENCES users(id),
        storage_key     text NOT NULL UNIQUE,
        file_name       varchar(255) NOT NULL,
        mime_type       varchar(100) NOT NULL,
        file_size_bytes bigint NOT NULL CHECK (file_size_bytes > 0),
        metadata        jsonb NOT NULL DEFAULT '{}',
        created_at      timestamptz NOT NULL DEFAULT now()
      );
      CREATE INDEX files_entity_idx ON files (tenant_id, entity_type, entity_id, collection, created_at);
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP TABLE IF EXISTS files`);
  }
}
