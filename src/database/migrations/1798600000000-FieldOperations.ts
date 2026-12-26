import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Acciones de campo ya aplicadas. El teléfono las reenvía cuando no sabe si llegaron: el
 * identificador que él genera evita aplicarlas dos veces.
 */
export class FieldOperations1798600000000 implements MigrationInterface {
  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE field_operations (
        user_id       uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        id            uuid NOT NULL,
        assignment_id uuid NOT NULL REFERENCES assignments(id) ON DELETE CASCADE,
        action        varchar(50) NOT NULL,
        -- Cuándo se hizo y cuándo llegó: difieren si se trabajó sin conexión.
        performed_at  timestamptz NOT NULL,
        received_at   timestamptz NOT NULL DEFAULT now(),
        PRIMARY KEY (user_id, id)
      );
      CREATE INDEX ix_field_operations_assignment ON field_operations (assignment_id);
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP TABLE field_operations`);
  }
}
