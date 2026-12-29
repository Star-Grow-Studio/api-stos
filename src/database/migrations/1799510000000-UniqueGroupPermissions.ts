import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Quita permisos repetidos dentro de un grupo. `PermissionGroups` agregaba `projects:portfolio` a
 * Líderes y Responsables aunque ya lo tuvieran, si el catálogo se había sincronizado antes.
 * Va aparte porque aquella migración ya corrió en algunas bases; quién puede hacer qué no cambia.
 */
export class UniqueGroupPermissions1799510000000 implements MigrationInterface {
  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      UPDATE permission_groups g
         SET permissions = ARRAY(SELECT DISTINCT code FROM unnest(g.permissions) code ORDER BY code)
       WHERE cardinality(g.permissions) > (SELECT count(DISTINCT code) FROM unnest(g.permissions) code);
    `);
  }

  /** Los repetidos no aportaban nada: no se restauran. */
  async down(): Promise<void> {}
}
