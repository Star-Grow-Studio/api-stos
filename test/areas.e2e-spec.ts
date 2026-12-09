import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { rm } from 'node:fs/promises';
import { join } from 'node:path';
import request from 'supertest';
import { DataSource } from 'typeorm';
import { AppModule } from '../src/app.module';
import { configureApp } from '../src/app.setup';

/** Áreas, subáreas y sus fotos. Lo creado lleva el prefijo E2E-AR- y se elimina al terminar. */
const run = Date.now().toString(36).toUpperCase();
const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.from('prueba')]);

describe('Areas (e2e)', () => {
  let app: INestApplication;
  let http: ReturnType<typeof request>;
  let db: DataSource;
  let admin: string;
  let employee: string;
  let projectId: string;
  let secondProjectId: string;

  const as = (token: string) => ({ Authorization: `Bearer ${token}` });
  const login = async (email: string) =>
    (await http.post('/api/auth/login').send({ email, password: 'Dev12345!' }).expect(200)).body.accessToken as string;
  const areas = (id = projectId) => `/api/projects/${id}/areas`;
  const create = (body: object, id = projectId) => http.post(areas(id)).set(as(admin)).send(body);
  const project = async (suffix: string) =>
    (
      await http
        .post('/api/projects')
        .set(as(admin))
        .send({ code: `E2E-AR-${run}${suffix}`, name: 'Áreas', client: 'C', owner: 'O', startDate: '2026-10-01', endDate: '2026-11-01' })
        .expect(201)
    ).body.id as string;

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = moduleRef.createNestApplication();
    configureApp(app);
    await app.init();
    http = request(app.getHttpServer());
    db = app.get(DataSource);
    admin = await login('admin@demo.local');
    employee = await login('employee@demo.local');
    projectId = await project('A');
    secondProjectId = await project('B');
  });

  afterAll(async () => {
    const dir = process.env.FILES_LOCAL_DIR ?? 'storage';
    const ids = [projectId, secondProjectId];
    const stored = await db.query(`SELECT storage_key FROM files WHERE entity_id = ANY($1)`, [ids]);
    await db.query(`DELETE FROM files WHERE entity_id = ANY($1)`, [ids]);
    await Promise.all(stored.map((r: { storage_key: string }) => rm(join(dir, r.storage_key), { force: true })));
    await db.query(`DELETE FROM projects WHERE id = ANY($1)`, [ids]);
    await app.close();
  });

  it('exige sesión, permiso de edición y un proyecto existente', async () => {
    await http.get(areas()).expect(401);
    // El colaborador solo ve los proyectos a los que está asignado.
    await http.get(areas()).set(as(employee)).expect(404);
    await db.query(
      `INSERT INTO project_members (project_id, user_id, tenant_id)
       SELECT p.id, u.id, p.tenant_id FROM projects p, users u WHERE p.id = $1 AND u.email = 'employee@demo.local'`,
      [projectId],
    );
    await http.get(areas()).set(as(employee)).expect(200);
    await http.post(areas()).set(as(employee)).send({ name: 'X' }).expect(403);
    await http.get(areas('00000000-0000-4000-8000-000000000000')).set(as(admin)).expect(404);
  });

  it('crea, edita y valida la jerarquía de dos niveles', async () => {
    const area = (await create({ name: '  Torre A ', description: 'Principal' }).expect(201)).body;
    expect(area).toMatchObject({ name: 'Torre A', parentId: null, photosCount: 0 });
    const sub = (await create({ name: 'Lobby', parentId: area.id }).expect(201)).body;
    expect(sub.parentId).toBe(area.id);

    await create({ name: 'Tercer nivel', parentId: sub.id }).expect(400);
    await create({ name: 'Cruzada', parentId: area.id }, secondProjectId).expect(400);
    await create({ name: '   ' }).expect(400);
    await create({ name: 'a'.repeat(161) }).expect(400);

    const edited = await http.patch(`${areas()}/${area.id}`).set(as(admin)).send({ description: null }).expect(200);
    expect(edited.body).toMatchObject({ name: 'Torre A', description: null });
    await http.patch(`${areas()}/${area.id}`).set(as(admin)).send({ name: null }).expect(400);
    await http.patch(`${areas(secondProjectId)}/${area.id}`).set(as(admin)).send({ name: 'x' }).expect(404);
  });

  it('asocia fotos a un área y las conserva al eliminarla', async () => {
    const area = (await create({ name: 'Sótano' }).expect(201)).body;
    const sub = (await create({ name: 'Bombas', parentId: area.id }).expect(201)).body;
    const photos = `/api/projects/${projectId}/photos`;
    const upload = (areaId: string) => http.post(photos).set(as(admin)).field('areaId', areaId).attach('files', PNG, 'a.png');

    const [photo] = (await upload(sub.id).expect(201)).body;
    expect(photo.metadata).toEqual({ areaId: sub.id });
    const foreign = (await create({ name: 'Ajena' }, secondProjectId).expect(201)).body;
    await upload(foreign.id).expect(400);
    await http.patch(`${photos}/${photo.id}`).set(as(admin)).send({ areaId: foreign.id }).expect(400);

    const list = (await http.get(areas()).set(as(admin)).expect(200)).body;
    expect(list.find((a: { id: string }) => a.id === sub.id).photosCount).toBe(1);

    await http.delete(`${areas()}/${area.id}`).set(as(admin)).expect(409);
    await http.delete(`${areas()}/${sub.id}`).set(as(admin)).expect(204);
    await http.delete(`${areas()}/${area.id}`).set(as(admin)).expect(204);

    const remaining = (await http.get(photos).set(as(admin)).expect(200)).body;
    expect(remaining).toHaveLength(1);
    expect(remaining[0].metadata).toEqual({});
  });
});
