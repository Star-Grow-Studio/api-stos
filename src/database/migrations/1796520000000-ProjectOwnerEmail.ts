import { MigrationInterface, QueryRunner } from 'typeorm';

/** Correo del responsable del proyecto (opcional): destino de las notificaciones por SMTP. */
export class ProjectOwnerEmail1796520000000 implements MigrationInterface {
  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`ALTER TABLE projects ADD COLUMN owner_email varchar(254)`);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`ALTER TABLE projects DROP COLUMN IF EXISTS owner_email`);
  }
}
