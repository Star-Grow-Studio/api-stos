import { MigrationInterface, QueryRunner } from 'typeorm';

/** Mientras no hay correo, la invitación se entrega copiando su enlace: queda en su recorrido. */
export class InvitationLinks1799550000000 implements MigrationInterface {
  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      ALTER TABLE invitation_events DROP CONSTRAINT ck_invitation_events_type;
      ALTER TABLE invitation_events ADD CONSTRAINT ck_invitation_events_type
        CHECK (type IN ('sent', 'failed', 'opened', 'visited', 'link'));
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      DELETE FROM invitation_events WHERE type = 'link';
      ALTER TABLE invitation_events DROP CONSTRAINT ck_invitation_events_type;
      ALTER TABLE invitation_events ADD CONSTRAINT ck_invitation_events_type
        CHECK (type IN ('sent', 'failed', 'opened', 'visited'));
    `);
  }
}
