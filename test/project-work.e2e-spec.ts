import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { DataSource } from 'typeorm';
import { AppModule } from '../src/app.module';
import { configureApp } from '../src/app.setup';

/** Equipo, actividades e invitaciones de un proyecto. Lo creado lleva E2E-PW- y se elimina al terminar. */
const run = Date.now().toString(36).toUpperCase();
const email = `e2e-pw-${run.toLowerCase()}@example.com`;

describe('Project work (e2e)', () => {
  let app: INestApplication;
  let http: ReturnType<typeof request>;
  let db: DataSource;
  let admin: string;
  let employee: string;
  let projectId: string;
  let ids: Record<string, string>;

  const as = (token: string) => ({ Authorization: `Bearer ${token}` });
  const login = async (address: string) =>
    (await http.post('/api/auth/login').send({ email: address, password: 'Dev12345!' }).expect(200)).body
      .accessToken as string;
  const path = (rest: string) => `/api/projects/${projectId}/${rest}`;

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = moduleRef.createNestApplication();
    configureApp(app);
    await app.init();
    http = request(app.getHttpServer());
    db = app.get(DataSource);
    admin = await login('admin@demo.local');
    employee = await login('employee@demo.local');
    const users = await db.query(`SELECT id, email FROM users WHERE email LIKE '%@demo.local'`);
    ids = Object.fromEntries(users.map((u: { id: string; email: string }) => [u.email.split('@')[0], u.id]));
    projectId = (
      await http
        .post('/api/projects')
        .set(as(admin))
        .send({ code: `E2E-PW-${run}`, name: 'Equipo', client: 'C', owner: 'O', startDate: '2026-10-01', endDate: '2026-11-01' })
        .expect(201)
    ).body.id;
  });

  afterAll(async () => {
    await db.query(`DELETE FROM projects WHERE id = $1`, [projectId]);
    await app.close();
  });

  it('exige permiso para gestionar el equipo', async () => {
    await http.get(path('work')).expect(401);
    await http.put(path('team')).set(as(employee)).send({ members: [] }).expect(403);
  });

  it('el equipo recibe actividades y el historial nombra a quien hizo el cambio', async () => {
    const members = ['admin', 'employee', 'lead'].map((who) => ({ userId: ids[who], role: 'Residente' }));
    const { body: work } = await http.put(path('team')).set(as(admin)).send({ members }).expect(200);
    expect(work.team).toHaveLength(3);
    expect(work.activities[0].title).toContain('incorporó 3 integrantes');

    const member = work.team.find((m: { userId: string }) => m.userId === ids.employee);
    const created = await http
      .post(path('tasks'))
      .set(as(admin))
      .send({ tasks: [{ name: 'Revisar losa', memberId: member.id, dueDate: '2026-10-10', status: 'pending', priority: 'medium' }] });
    expect(created.status).toBeLessThan(300);
    const [task] = created.body.tasks;
    const { body: updated } = await http
      .patch(path(`tasks/${task.id}`))
      .set(as(admin))
      .send({ status: 'completed' })
      .expect(200);
    expect(updated.tasks[0].status).toBe('completed');
    // Lo hizo el administrador, no el responsable.
    expect(updated.activities[0].title).toContain('Admin Demo');
  });

  it('los cargos son de cada proyecto', async () => {
    const { body: roles } = await http.post(path('roles')).set(as(admin)).send({ name: 'Paisajismo' }).expect(201);
    const created = roles.find((r: { name: string }) => r.name === 'Paisajismo');
    expect(created).toMatchObject({ active: true, people: 0 });
    await http.post(path('roles')).set(as(admin)).send({ name: 'paisajismo' }).expect(409);
    await http.delete(path(`roles/${created.id}`)).set(as(admin)).expect(200);
  });

  it('un invitado queda pendiente, sin entrar al equipo, y se puede retirar', async () => {
    const { body: work } = await http
      .post(path('team/invitations'))
      .set(as(admin))
      .send({ email, role: 'Topografía' })
      .expect((res) => expect(res.status).toBeLessThan(300));
    expect(work.team.map((m: { name: string }) => m.name)).not.toContain(email);
    expect(work.invitations).toEqual([expect.objectContaining({ email, role: 'Topografía' })]);
    await http.post(path('team/invitations')).set(as(admin)).send({ email: 'employee@demo.local', role: 'R' }).expect(409);

    const { body: after } = await http
      .delete(path(`team/invitations/${work.invitations[0].id}`))
      .set(as(admin))
      .expect(200);
    expect(after.invitations).toEqual([]);
  });

  it('solo se asigna trabajo a quien puede ejecutarlo', async () => {
    const { body } = await http.get('/api/assignments/assignees').set(as(admin)).expect(200);
    const assignable = body.map((p: { userId: string }) => p.userId);
    expect(assignable).toEqual(expect.arrayContaining([ids.admin, ids.employee]));
    expect(assignable).not.toContain(ids.owner);
  });
});
