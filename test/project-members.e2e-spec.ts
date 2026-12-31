import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { DataSource } from 'typeorm';
import { AppModule } from '../src/app.module';
import { configureApp } from '../src/app.setup';

/** Responsable y colaborador solo ven sus proyectos. Lo creado lleva el prefijo E2E-CL- y se elimina al terminar. */
const run = Date.now().toString(36).toUpperCase();

describe('Visibilidad por asignación (e2e)', () => {
  let app: INestApplication;
  let http: ReturnType<typeof request>;
  let db: DataSource;
  let admin: string;
  let client: string;
  const ids: string[] = [];

  const as = (token: string) => ({ Authorization: `Bearer ${token}` });
  const login = async (email: string) =>
    (await http.post('/api/auth/login').send({ email, password: 'Dev12345!' }).expect(200)).body.accessToken as string;
  const create = async (token: string, suffix: string) => {
    const code = `E2E-CL-${run}${suffix}`;
    const body = { code, name: code, client: code, owner: 'O', startDate: '2026-10-01', endDate: '2026-11-01' };
    const res = await http.post('/api/projects').set(as(token)).send(body).expect(201);
    ids.push(res.body.id);
    return res.body;
  };
  const visible = async () =>
    (await http.get(`/api/projects?search=E2E-CL-${run}`).set(as(client)).expect(200)).body.items.map(
      (p: { id: string }) => p.id,
    );

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = moduleRef.createNestApplication();
    configureApp(app);
    await app.init();
    http = request(app.getHttpServer());
    db = app.get(DataSource);
    admin = await login('admin@demo.local');
    client = await login('owner@demo.local');
  });

  afterAll(async () => {
    await db.query(`DELETE FROM projects WHERE id = ANY($1)`, [ids]);
    await app.close();
  });

  it('no ve proyectos ajenos, ni sus fotos, áreas o filtros', async () => {
    const other = await create(admin, 'A');
    expect(await visible()).toEqual([]);
    for (const path of ['', '/photos', '/areas']) {
      await http.get(`/api/projects/${other.id}${path}`).set(as(client)).expect(404);
    }
    await http.patch(`/api/projects/${other.id}`).set(as(client)).send({ name: 'Cambiado' }).expect(403);
    await http.post(`/api/projects/${other.id}/areas`).set(as(client)).send({ name: 'x' }).expect(403);
    const facets = (await http.get('/api/projects/facets').set(as(client)).expect(200)).body;
    expect(facets.clients).not.toContain(other.client);
    await http.get(`/api/projects/${other.id}/members`).set(as(client)).expect(403);
  });

  it.each(['owner@demo.local', 'employee@demo.local'])('%s solo ve, sin cambiar, lo que le asignan', async (email) => {
    const token = await login(email);
    const assigned = await create(admin, email.slice(0, 3).toUpperCase());
    const url = `/api/projects/${assigned.id}/members`;
    const candidates = (await http.get(url).set(as(admin)).expect(200)).body;
    const me = candidates.find((c: { email: string }) => c.email === email);
    expect(candidates.some((c: { email: string }) => c.email === 'admin@demo.local')).toBe(false);
    await http.get(`/api/projects/${assigned.id}`).set(as(token)).expect(404);

    await http.put(url).set(as(admin)).send({ userIds: [me.userId] }).expect(200);
    const list = (await http.get(`/api/projects?search=E2E-CL-${run}`).set(as(token)).expect(200)).body.items;
    expect(list.map((p: { id: string }) => p.id)).toEqual([assigned.id]);
    const seen = (await http.get(`/api/projects/${assigned.id}`).set(as(token)).expect(200)).body;
    expect(seen.actions).toContain('projects:read');
    expect(seen.actions).not.toContain('projects:update');
    await http.patch(`/api/projects/${assigned.id}`).set(as(token)).send({ name: 'Cambiado' }).expect(403);
    await http.post('/api/projects').set(as(token)).send({}).expect(403);
    await http.get(url).set(as(token)).expect(403);

    await http.put(url).set(as(admin)).send({ userIds: [] }).expect(200);
    await http.get(`/api/projects/${assigned.id}`).set(as(token)).expect(404);

    // Entrar al equipo da el acceso, que no se quita desde aquí; salir del equipo lo retira.
    const team = (members: object[]) =>
      http.put(`/api/projects/${assigned.id}/team`).set(as(admin)).send({ members }).expect(200);
    await team([{ userId: me.userId, role: 'Residente de obra' }]);
    const kept = (await http.put(url).set(as(admin)).send({ userIds: [] }).expect(200)).body;
    expect(kept.find((c: { email: string }) => c.email === email)).toMatchObject({
      assigned: true,
      position: 'Residente de obra',
    });
    await http.get(`/api/projects/${assigned.id}`).set(as(token)).expect(200);
    await team([]);
    await http.get(`/api/projects/${assigned.id}`).set(as(token)).expect(404);
  });
});
