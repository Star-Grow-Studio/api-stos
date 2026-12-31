import { MigrationInterface, QueryRunner } from 'typeorm';

/** Permisos que se separaron de otro más amplio: quien tenía el amplio conserva todo lo que hacía. */
const SPLIT: Record<string, string[]> = {
  'projects:update': ['projects:add-tasks', 'projects:edit-tasks', 'projects:manage-team'],
  'assignments:create': ['assignments:edit', 'assignments:reopen', 'assignments:cancel', 'assignments:plan'],
  'requests:manage': ['requests:read-all', 'requests:assign', 'requests:configure-portal'],
  'reports:export': ['reports:delete'],
};

export class ActionPermissions1799530000000 implements MigrationInterface {
  public async up(queryRunner: QueryRunner): Promise<void> {
    for (const [code, parts] of Object.entries(SPLIT)) {
      await queryRunner.query(
        `UPDATE permission_groups
            SET permissions = ARRAY(SELECT DISTINCT c FROM unnest(permissions || $2::text[]) c ORDER BY c)
          WHERE $1 = ANY(permissions)`,
        [code, parts],
      );
    }
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `UPDATE permission_groups SET permissions = ARRAY(SELECT c FROM unnest(permissions) c WHERE c <> ALL($1::text[]))`,
      [Object.values(SPLIT).flat()],
    );
  }
}
