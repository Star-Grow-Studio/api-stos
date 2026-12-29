import dataSource from './data-source';
import * as argon2 from 'argon2';
import { createDefaultGroups } from '../modules/access-control/default-groups';

const DEV_PASSWORD = 'Dev12345!';

const PLANS_SEED = [
  {
    code: 'starter',
    name: 'Starter',
    maxUsers: 10,
    maxProjects: 5,
    storageBytes: 1073741824,
    modules: ['projects', 'assignments', 'requests'],
  },
  {
    code: 'basic',
    name: 'Básico',
    maxUsers: 25,
    maxProjects: 50,
    storageBytes: 21474836480,
    modules: ['projects', 'assignments', 'evidence', 'requests'],
  },
  {
    code: 'professional',
    name: 'Profesional',
    maxUsers: 100,
    maxProjects: 500,
    storageBytes: 107374182400,
    modules: ['projects', 'assignments', 'evidence', 'employees', 'reports', 'feedback', 'requests'],
  },
  {
    code: 'enterprise',
    name: 'Enterprise',
    maxUsers: 1000,
    maxProjects: 5000,
    storageBytes: 1099511627776,
    modules: [
      'projects',
      'assignments',
      'evidence',
      'employees',
      'reports',
      'feedback',
      'requests',
      'analytics',
    ],
  },
] as const;

async function main() {
  if (process.env.NODE_ENV === 'production') throw new Error('El seed no corre en producción');
  await dataSource.initialize();

  await dataSource.transaction(async (tx) => {
    const one = async (sql: string, params: unknown[]) => {
      const rows = await tx.query(sql, params);
      if (!rows[0]) throw new Error(`Sin resultado: ${sql}`);
      return rows[0].id as string;
    };
    const roleId = (code: string) => one('SELECT id FROM roles WHERE code = $1', [code]);
    const moduleRows: { id: string; code: string }[] = await tx.query(
      'SELECT id, code FROM modules WHERE is_active',
    );
    const moduleByCode = new Map(moduleRows.map((m) => [m.code, m.id]));

    // Limpia asignaciones de módulos obsoletos desactivados en catálogo.
    await tx.query(
      `DELETE FROM plan_modules WHERE module_id IN (SELECT id FROM modules WHERE NOT is_active)`,
    );

    let starterPlanId = '';
    for (const p of PLANS_SEED) {
      const planId = await one(
        `INSERT INTO plans (code, name, max_users, max_projects, storage_limit_bytes)
         VALUES ($1, $2, $3, $4, $5)
         ON CONFLICT (code) DO UPDATE SET name = EXCLUDED.name RETURNING id`,
        [p.code, p.name, p.maxUsers, p.maxProjects, p.storageBytes],
      );
      if (p.code === 'starter') {
        starterPlanId = planId;
      }

      for (const modCode of p.modules) {
        const modId = moduleByCode.get(modCode);
        if (!modId) continue;
        await tx.query(
          `INSERT INTO plan_modules (plan_id, module_id) VALUES ($1, $2) ON CONFLICT DO NOTHING`,
          [planId, modId],
        );
      }
    }

    const tenantId = await one(
      `INSERT INTO tenants (name, legal_name, contact_email, sector, slug, subdomain, plan_id)
       VALUES ('Empresa Demo', 'Empresa Demo S.A.S.', 'admin@demo.local', 'servicios', 'demo', 'demo', $1)
       ON CONFLICT (slug) DO UPDATE
         SET name = EXCLUDED.name,
             legal_name = COALESCE(tenants.legal_name, EXCLUDED.legal_name),
             contact_email = COALESCE(tenants.contact_email, EXCLUDED.contact_email),
             subdomain = COALESCE(tenants.subdomain, EXCLUDED.subdomain)
       RETURNING id`,
      [starterPlanId],
    );
    await tx.query(
      `INSERT INTO tenant_settings (tenant_id) VALUES ($1) ON CONFLICT DO NOTHING`,
      [tenantId],
    );

    const hash = await argon2.hash(DEV_PASSWORD);
    const user = (email: string, first: string) =>
      one(
        `INSERT INTO users (email, password_hash, first_name, last_name)
         VALUES ($1, $2, $3, 'Demo')
         ON CONFLICT (email) DO UPDATE SET first_name = EXCLUDED.first_name RETURNING id`,
        [email, hash, first],
      );
    const groups = await createDefaultGroups(tx, tenantId);
    const member = async (userId: string, group: string) => {
      const memberId = await one(
        `INSERT INTO tenant_users (tenant_id, user_id) VALUES ($1, $2)
         ON CONFLICT (tenant_id, user_id) DO UPDATE SET updated_at = now() RETURNING id`,
        [tenantId, userId],
      );
      await tx.query(`DELETE FROM permission_group_members WHERE tenant_user_id = $1`, [memberId]);
      await tx.query(
        `INSERT INTO permission_group_members (group_id, tenant_user_id, tenant_id) VALUES ($1, $2, $3)`,
        [groups[group], memberId, tenantId],
      );
    };

    // Admin de plataforma que además es admin del tenant demo (2 contextos)
    const superId = await user('admin@platform.local', 'Super');
    await tx.query(
      `INSERT INTO platform_admins (user_id, role_id) VALUES ($1, $2)
       ON CONFLICT (user_id) DO UPDATE SET role_id = EXCLUDED.role_id`,
      [superId, await roleId('super_admin')],
    );
    await member(superId, 'tenant_admin');

    await member(await user('admin@demo.local', 'Admin'), 'tenant_admin');
    await member(await user('lead@demo.local', 'Lider'), 'team_lead');
    await member(await user('employee@demo.local', 'Colaborador'), 'employee');
    await member(await user('owner@demo.local', 'Cliente'), 'owner');
  });

  console.log(`Seed listo. Contraseña de todos: ${DEV_PASSWORD}`);
  await dataSource.destroy();
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
