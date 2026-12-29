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
    const owned = `entity_id = ANY($1) OR entity_id IN (SELECT id FROM areas WHERE project_id = ANY($1))`;
    const stored = await db.query(`SELECT storage_key FROM files WHERE ${owned}`, [ids]);
    await db.query(`DELETE FROM files WHERE ${owned}`, [ids]);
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

  it('pone, cambia y quita la imagen del área', async () => {
    const area = (await create({ name: 'Con imagen' }).expect(201)).body;
    expect(area.imageUrl).toBeNull();
    const image = `${areas()}/${area.id}/image`;
    const put = (token = admin) => http.put(image).set(as(token)).attach('file', PNG, 'a.png');
    const inDb = async () => (await db.query(`SELECT id FROM files WHERE entity_id = $1`, [area.id])).length;

    const first = (await put().expect(200)).body.imageUrl as string;
    await http.get(`/api/${first}`).expect(200).expect('Content-Type', /image\/png/);
    const second = (await put().expect(200)).body.imageUrl as string;
    expect(second.split('?')[0]).not.toBe(first.split('?')[0]);
    await http.get(`/api/${first}`).expect(404);
    expect(await inDb()).toBe(1);

    // No es una foto de la galería, y editar el área no la pierde.
    const edited = (await http.patch(`${areas()}/${area.id}`).set(as(admin)).send({ name: 'Otra' }).expect(200)).body;
    expect(edited).toMatchObject({ photosCount: 0, imageUrl: expect.any(String) });

    await put(employee).expect(403);
    await http.put(image).set(as(admin)).expect(400);
    await http.put(image).set(as(admin)).attach('file', Buffer.from('texto'), 'a.png').expect(415);
    await http.put(`${areas(secondProjectId)}/${area.id}/image`).set(as(admin)).attach('file', PNG, 'a.png').expect(404);
    expect(await inDb()).toBe(1);

    expect((await http.delete(image).set(as(admin)).expect(200)).body.imageUrl).toBeNull();
    expect(await inDb()).toBe(0);

    await put().expect(200);
    await http.delete(`${areas()}/${area.id}`).set(as(admin)).expect(204);
    expect(await inDb()).toBe(0);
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
