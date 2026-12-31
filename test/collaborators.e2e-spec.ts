import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { DataSource } from 'typeorm';
import { AppModule } from '../src/app.module';
import { configureApp } from '../src/app.setup';
import { useDefaultRules } from './demo-rules';

const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==',
  'base64',
);
const AT = { latitude: 10.99, longitude: -74.8 };

describe('Colaboradores y evidencias (e2e)', () => {
  let app: INestApplication;
  let db: DataSource;
  let restoreRules: () => Promise<unknown>;
  let http: ReturnType<typeof request>;
  let admin: string;
  let employee: string;
  let employeeId: string;
  let adminId: string;
  let projectId: string;
  let ownId: string;
  let otherId: string;
  let profile: Record<string, unknown>;
  let memberships: Array<{ project_id: string; tenant_id: string }>;
  const run = Date.now().toString(36).toUpperCase();
  const as = (token: string) => ({ Authorization: `Bearer ${token}` });
  const login = async (email: string) =>
    (await http.post('/api/auth/login').send({ email, password: 'Dev12345!' })).body.accessToken as string;
  const userId = async (email: string) => (await db.query(`SELECT id FROM users WHERE email = $1`, [email]))[0].id;

  /** Asignación tomada y con una foto, lista para aparecer en Evidencias. */
  const withPhoto = async () => {
    const [assigneeId, token] = [employeeId, employee];
    const created = await http.post('/api/assignments').set(as(admin)).send({
      projectId, assigneeId, title: `Evidencia ${run}`, priority: 'Media', dueDate: '2030-01-01', tasks: ['Revisar'],
    }).expect(201);
    const id = created.body.id as string;
    await http.post(`/api/assignments/${id}/start`).set(as(token)).send({}).expect(200);
    await http.post(`/api/assignments/${id}/evidences`).set(as(token))
      .field('latitude', AT.latitude).field('longitude', AT.longitude).field('accuracy', 10)
      .attach('file', PNG, 'foto.png').expect(201);
    return id;
  };

  beforeAll(async () => {
    const module = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = module.createNestApplication();
    configureApp(app);
    await app.init();
    db = app.get(DataSource);
    restoreRules = await useDefaultRules(db);
    http = request(app.getHttpServer());
    admin = await login('admin@demo.local');
    employee = await login('employee@demo.local');
    employeeId = await userId('employee@demo.local');
    adminId = await userId('admin@demo.local');
    [profile] = await db.query(`SELECT phone, job_title, specialty FROM users WHERE id = $1`, [employeeId]);
    memberships = await db.query(`SELECT project_id, tenant_id FROM project_members WHERE user_id = $1`, [employeeId]);
    projectId = (
      await http.post('/api/projects').set(as(admin))
        .send({ code: `E2E-EV-${run}`, name: 'Evidencias', client: 'C', owner: 'O', startDate: '2026-10-01', endDate: '2030-02-01' })
        .expect(201)
    ).body.id;
    await http.put(`/api/projects/${projectId}/location`).set(as(admin))
      .send({ ...AT, radiusMeters: 150 }).expect(200);
    ownId = await withPhoto();
    otherId = await withPhoto();
    // Una evidencia de otra persona: no se puede asignar labores al administrador desde la API.
    await db.query(`UPDATE assignments SET assignee_id = $2 WHERE id = $1`, [otherId, adminId]);
  });

  afterAll(async () => {
    await db.query(
      `DELETE FROM files WHERE entity_type = 'assignment' AND entity_id IN (SELECT id FROM assignments WHERE project_id = $1)`,
      [projectId],
    );
    await db.query(`DELETE FROM assignments WHERE project_id = $1`, [projectId]);
    await db.query(`DELETE FROM projects WHERE id = $1`, [projectId]);
    await db.query(`UPDATE users SET phone = $2, job_title = $3, specialty = $4 WHERE id = $1`,
      [employeeId, profile.phone, profile.job_title, profile.specialty]);
    await db.query(`DELETE FROM project_members WHERE user_id = $1`, [employeeId]);
    for (const m of memberships) {
      await db.query(`INSERT INTO project_members (project_id, user_id, tenant_id) VALUES ($1, $2, $3)`,
        [m.project_id, employeeId, m.tenant_id]);
    }
    await restoreRules();
    await app.close();
  });

  it('solo el administrador ve y edita el directorio de colaboradores', async () => {
    await http.get('/api/collaborators').set(as(employee)).expect(403);
    await http.patch(`/api/collaborators/${employeeId}`).set(as(employee)).send({ jobTitle: 'Jefe' }).expect(403);

    const updated = await http.patch(`/api/collaborators/${employeeId}`).set(as(admin))
      .send({ jobTitle: 'Instalador', specialty: 'Eléctrica', projectIds: [projectId] }).expect(200);
    expect(updated.body).toMatchObject({ jobTitle: 'Instalador', specialty: 'Eléctrica' });
    expect(updated.body.projects.map((p: { id: string }) => p.id)).toEqual([projectId]);
    expect(updated.body.workProjects.map((p: { id: string }) => p.id)).toContain(projectId);
    expect(updated.body.inProgress).toBeGreaterThan(0);

    const list = await http.get('/api/collaborators').set(as(admin)).expect(200);
    expect(list.body.map((c: { id: string }) => c.id)).toEqual(expect.arrayContaining([employeeId, adminId]));
  });

  it('el administrador ve todas las evidencias y el colaborador solo las suyas', async () => {
    const ids = async (token: string) =>
      (await http.get('/api/evidence').set(as(token)).expect(200)).body.map((e: { id: string }) => e.id);
    expect(await ids(admin)).toEqual(expect.arrayContaining([ownId, otherId]));
    const mine = await ids(employee);
    expect(mine).toContain(ownId);
    expect(mine).not.toContain(otherId);
    await http.get(`/api/evidence/${otherId}`).set(as(employee)).expect(404);
    await http.post(`/api/evidence/${otherId}/comments`).set(as(employee)).send({ content: 'Hola' }).expect(404);
  });

  it('solo quien revisa aprueba; pedir correcciones reabre lo ya cerrado', async () => {
    await http.post(`/api/evidence/${ownId}/approve`).set(as(employee)).expect(403);
    const approved = await http.post(`/api/evidence/${ownId}/approve`).set(as(admin)).expect(200);
    expect(approved.body.status).toBe('approved');

    await db.query(`UPDATE assignments SET status = 'completed', completed_at = now() WHERE id = $1`, [ownId]);
    const rejected = await http.post(`/api/evidence/${ownId}/corrections`).set(as(admin))
      .send({ reason: 'Falta una toma general', dueDate: '2030-01-15' }).expect(200);
    expect(rejected.body).toMatchObject({ status: 'rejected', assignmentStatus: 'in_progress' });

    const commented = await http.post(`/api/evidence/${ownId}/comments`).set(as(employee))
      .send({ content: 'La subo hoy' }).expect(201);
    expect(commented.body.comments.at(-1).content).toBe('La subo hoy');

    // Una foto nueva vuelve a dejarla pendiente de revisión.
    await http.post(`/api/assignments/${ownId}/evidences`).set(as(employee))
      .field('latitude', AT.latitude).field('longitude', AT.longitude).field('accuracy', 10)
      .attach('file', PNG, 'otra.png').expect(201);
    const after = await http.get(`/api/evidence/${ownId}`).set(as(employee)).expect(200);
    expect(after.body.status).toBe('pending');
    expect(after.body.photos).toHaveLength(2);
  });

  it('completar aprueba las evidencias, salvo que falte la foto pedida', async () => {
    const id = await withPhoto();
    const photo = () =>
      http.post(`/api/assignments/${id}/evidences`).set(as(employee))
        .field('latitude', AT.latitude).field('longitude', AT.longitude).field('accuracy', 10)
        .attach('file', PNG, 'otra.png').expect(201);
    const complete = () => http.post(`/api/assignments/${id}/complete`).set(as(employee)).send({ comment: 'Evidencias cargadas en campo' }).expect(200);
    const evidence = async () => (await http.get(`/api/evidence/${id}`).set(as(admin)).expect(200)).body;

    await photo();
    const detail = await http.get(`/api/assignments/${id}`).set(as(employee)).expect(200);
    for (const task of detail.body.tasks) {
      await http.patch(`/api/assignments/${id}/tasks/${task.id}`).set(as(employee)).send({ completed: true }).expect(200);
    }
    expect((await evidence()).status).toBe('pending');
    await complete();
    expect(await evidence()).toMatchObject({ status: 'approved', reviewedBy: '' });

    await http.post(`/api/evidence/${id}/corrections`).set(as(admin)).send({ reason: 'Foto tapada' }).expect(200);
    await complete();
    expect((await evidence()).status).toBe('rejected');
  });
});
