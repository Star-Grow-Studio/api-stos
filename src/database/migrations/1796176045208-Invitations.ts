import { MigrationInterface, QueryRunner } from 'typeorm';

export class Invitations1796176045208 implements MigrationInterface {
  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE invitations (
        id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        tenant_id    uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
        email        citext NOT NULL,
        role_id      uuid NOT NULL,
        role_scope   scope_type NOT NULL DEFAULT 'tenant' CHECK (role_scope = 'tenant'),
        token_hash   text NOT NULL UNIQUE,
        invited_by   uuid REFERENCES users(id) ON DELETE SET NULL,
        expires_at   timestamptz NOT NULL,
        last_sent_at timestamptz NOT NULL DEFAULT now(),
        accepted_at  timestamptz,
        accepted_by  uuid REFERENCES users(id) ON DELETE SET NULL,
        revoked_at   timestamptz,
        created_at   timestamptz NOT NULL DEFAULT now(),
        FOREIGN KEY (role_id, role_scope) REFERENCES roles (id, scope)
      );
      -- una sola invitación pendiente por correo y tenant
      CREATE UNIQUE INDEX ux_invitations_pending
        ON invitations (tenant_id, email) WHERE accepted_at IS NULL AND revoked_at IS NULL;
      CREATE INDEX ix_invitations_tenant ON invitations (tenant_id, created_at DESC);
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP TABLE IF EXISTS invitations`);
  }
}
