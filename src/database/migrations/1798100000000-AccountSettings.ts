import { MigrationInterface, QueryRunner } from 'typeorm';

/** Sesiones reconocibles, verificación en dos pasos, preferencias por usuario y permisos por empresa. */
export class AccountSettings1798100000000 implements MigrationInterface {
  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      ALTER TABLE refresh_tokens ADD COLUMN user_agent varchar(300), ADD COLUMN ip varchar(64),
        ADD COLUMN closed_by_user boolean NOT NULL DEFAULT false;

      ALTER TABLE users
        ADD COLUMN totp_secret     text,
        ADD COLUMN totp_enabled_at timestamptz,
        ADD COLUMN totp_last_step  bigint,
        ADD COLUMN totp_recovery   jsonb NOT NULL DEFAULT '[]',
        ADD COLUMN preferences     jsonb NOT NULL DEFAULT '{}';

      ALTER TABLE tenant_settings ADD COLUMN role_permissions jsonb NOT NULL DEFAULT '{}';
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      ALTER TABLE tenant_settings DROP COLUMN role_permissions;
      ALTER TABLE users DROP COLUMN totp_secret, DROP COLUMN totp_enabled_at, DROP COLUMN totp_last_step,
        DROP COLUMN totp_recovery, DROP COLUMN preferences;
      ALTER TABLE refresh_tokens DROP COLUMN user_agent, DROP COLUMN ip, DROP COLUMN closed_by_user;
    `);
  }
}
