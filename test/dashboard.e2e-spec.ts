import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { DataSource } from 'typeorm';

import { AppModule } from '../src/app.module';
import { configureApp } from '../src/app.setup';
import { joinDemo } from './demo-groups';

const DEV_PASSWORD = 'Dev12345!';
const PEOPLE = { employee: 'panel.empleado@demo.local', owner: 'panel.responsable@demo.local' };

const GROUPS: Record<string, string> = {
  team_lead: 'Líderes de equipo',
  employee: 'Colaboradores',
  owner: 'Responsables de proyecto',
};

describe('Panel (e2e)', () => {
  let app: INestApplication;
  let db: DataSource;
  let http: ReturnType<typeof request>;
  const tokens: Record<string, string> = {};
  let requests = 0;

  const cleanup = async () => {
    await db.query(`DELETE FROM projects WHERE code = 'PANEL-E2E'`);
    for (const email of Object.values(PEOPLE)) {
      await db.query(`DELETE FROM tenant_users WHERE user_id IN (SELECT id FROM users WHERE email = $1)`, [email]);
      await db.query(`DELETE FROM users WHERE email = $1`, [email]);
    }
  };
  const login = async (email: string) =>
    (await http.post('/api/auth/login').set('X-Forwarded-For', `10.8.0.${++requests}`)
      .send({ email, password: DEV_PASSWORD }).expect(200)).body.accessToken as string;
  const panel = async (who: string, query = '') =>
    (await http.get(`/api/dashboard${query}`).set({ Authorization: `Bearer ${tokens[who]}` }).expect(200)).body;

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = moduleRef.createNestApplication();
    configureApp(app);
    await app.init();
    db = app.get(DataSource);
    http = request(app.getHttpServer());
    await cleanup();
    const argon2 = await import('argon2');
    const hash = await argon2.hash(DEV_PASSWORD);
    for (const [role, email] of Object.entries(PEOPLE)) {
      const [{ id }] = await db.query(
        `INSERT INTO users (email, password_hash, first_name, last_name) VALUES ($1, $2, 'Panel', 'E2E') RETURNING id`,
        [email, hash],
      );
      await joinDemo(db, id, GROUPS[role]!);
      tokens[role] = await login(email);
    }
    tokens.admin = await login('admin@demo.local');
  });

  afterAll(async () => {
    await cleanup();
    await app.close();
  });

  it('cada rol recibe solo lo suyo', async () => {
    const admin = await panel('admin');
    expect(admin.scope).toBe('tenant');
    const [{ n }] = await db.query(
      `SELECT count(*)::int AS n FROM tenant_users tu JOIN users u ON u.id = tu.user_id AND u.status = 'active'
        WHERE tu.status = 'active' AND tu.tenant_id = (SELECT id FROM tenants WHERE slug = 'demo')`,
    );
    expect(admin.summary.activeCollaborators).toBe(n);
    expect(admin.analytics.productivity.points).toHaveLength(8);
    expect(admin.analytics.compliance).toMatchObject({
      onTime: expect.any(Number),
      late: expect.any(Number),
      overdue: expect.any(Number),
      onTrack: expect.any(Number),
    });
    const { onTime, late, overdue, onTrack, total } = admin.analytics.compliance;
    expect(onTime + late + overdue + onTrack).toBe(total);
    expect(Array.isArray(admin.analytics.projectActivity)).toBe(true);
    expect(admin.analytics.projectActivity.length).toBeLessThanOrEqual(5);

    const employee = await panel('employee');
    expect(employee.scope).toBe('own');
    expect(employee.summary).toMatchObject({ pendingAssignments: 0, activeProjects: null, activeCollaborators: null });
    // El colaborador ve su propio cumplimiento, pero no el portafolio.
    expect(employee.analytics.compliance).not.toBeNull();
    expect(employee.analytics.projectActivity).toBeNull();
    expect(employee.analytics.recentAssignments).toEqual([]);
    expect(employee.options.employees).toEqual([]);

    const owner = await panel('owner');
    expect(owner.scope).toBe('none');
    expect(owner.summary).toMatchObject({ activeProjects: 0, pendingAssignments: null, openRequests: null });
    expect(owner.analytics.productivity).toBeNull();
    expect(owner.analytics.compliance).toBeNull();
  });

  it('acepta filtros y periodos largos, y rechaza uno invertido', async () => {
    const none = '00000000-0000-0000-0000-000000000000';
    const filtered = await panel('admin', `?projectIds=${none}&assignmentStatuses=pending&from=2026-01-01&to=2026-12-31`);
    expect(filtered.summary.pendingAssignments).toBe(0);
    expect(filtered.analytics.productivity.points).toHaveLength(12);
    await http.get('/api/dashboard?from=2026-02-01&to=2026-01-01')
      .set({ Authorization: `Bearer ${tokens.admin}` }).expect(400);
  });

  it('cuenta los datos reales y el colaborador solo ve lo suyo', async () => {
    const [{ tenantId, me, admin }] = await db.query(
      `SELECT t.id AS "tenantId", (SELECT id FROM users WHERE email = $1) AS me,
              (SELECT id FROM users WHERE email = 'admin@demo.local') AS admin
         FROM tenants t WHERE t.slug = 'demo'`,
      [PEOPLE.employee],
    );
    const [{ id: projectId }] = await db.query(
      `INSERT INTO projects (tenant_id, code, name, client, owner, start_date, end_date)
       VALUES ($1, 'PANEL-E2E', 'Proyecto panel', 'Cliente', 'Dueño', CURRENT_DATE, CURRENT_DATE + 30)
       RETURNING id`,
      [tenantId],
    );
    const add = (number: number, assignee: string, status: string, due: number) =>
      db.query(
        `INSERT INTO assignments (tenant_id, project_id, assignee_id, created_by, number, title, priority,
                                  status, due_date, completed_at)
         VALUES ($1, $2, $3, $4, $5, 'Labor panel', 'Media', $6::varchar, CURRENT_DATE + $7::int,
                 CASE WHEN $6::varchar = 'completed' THEN now() END)`,
        [tenantId, projectId, assignee, admin, number, status, due],
      );
    await add(99001, me, 'pending', -3);
    await add(99002, me, 'completed', 3);
    await add(99003, admin, 'in_progress', 3);

    const query = `?projectIds=${projectId}`;
    const all = await panel('admin', query);
    expect(all.summary).toMatchObject({
      pendingAssignments: 1, runningAssignments: 1, completedAssignments: 1, overdueAssignments: 1,
      overduePending: 1, standByAssignments: 0,
    });
    expect(all.analytics.recentAssignments).toHaveLength(3);
    expect(all.analytics.recentAssignments).toContainEqual(
      expect.objectContaining({ code: 'A-99001', priority: 'Media', status: 'pending', overdue: true, progress: 0 }),
    );

    const own = await panel('employee', query);
    expect(own.summary).toMatchObject({ pendingAssignments: 1, runningAssignments: 0, completedAssignments: 1 });
    expect(own.analytics.recentAssignments).toHaveLength(2);
    expect(own.analytics.productivity.points.at(-1).value).toBe(1);
    expect(own.analytics.recentNotifications.map((n: { title: string }) => n.title)).toContain(
      'Asignación completada',
    );
  });
});
