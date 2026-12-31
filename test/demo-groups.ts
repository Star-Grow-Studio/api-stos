import type { DataSource } from 'typeorm';

/** Suma un usuario a la empresa de demostración dentro de uno de sus grupos. */
export async function joinDemo(db: DataSource, userId: string, group: string): Promise<void> {
  await db.query(
    `WITH member AS (
       INSERT INTO tenant_users (tenant_id, user_id) SELECT id, $1 FROM tenants WHERE slug = 'demo' RETURNING id, tenant_id
     )
     INSERT INTO permission_group_members (group_id, tenant_user_id, tenant_id)
     SELECT g.id, member.id, member.tenant_id
       FROM member JOIN permission_groups g ON g.tenant_id = member.tenant_id AND g.name = $2`,
    [userId, group],
  );
}
