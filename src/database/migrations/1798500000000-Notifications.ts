import { MigrationInterface, QueryRunner } from 'typeorm';

/** Bandeja in-app: todo lo que PushService avisa queda guardado para la campana. */
export class Notifications1798500000000 implements MigrationInterface {
  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE notifications (
        id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        tenant_id  uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
        user_id    uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        category   varchar(20) NOT NULL
                   CHECK (category IN ('assignments', 'requests', 'evidence', 'reports', 'alerts', 'weekly')),
        title      text NOT NULL,
        body       text NOT NULL,
        url        text NOT NULL,
        read_at    timestamptz,
        created_at timestamptz NOT NULL DEFAULT now()
      );
      CREATE INDEX ix_notifications_feed ON notifications (tenant_id, user_id, created_at DESC);
      CREATE INDEX ix_notifications_unread ON notifications (tenant_id, user_id) WHERE read_at IS NULL;
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP TABLE notifications`);
  }
}
