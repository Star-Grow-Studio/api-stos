import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { existsSync } from 'node:fs';
import { rm } from 'node:fs/promises';
import { join } from 'node:path';
import request from 'supertest';
import { DataSource } from 'typeorm';
import { AppModule } from '../src/app.module';
import { configureApp } from '../src/app.setup';
import { FileUrlSigner } from '../src/modules/files/file-url-signer';

/**
 * Fotos de proyecto sobre el módulo genérico de archivos, de extremo a extremo.
 * Lo que crea lleva el prefijo E2E-PH- y se elimina (con sus archivos) al terminar.
 */
const run = Date.now().toString(36).toUpperCase();
const PNG = Buffer.concat([
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
  Buffer.from('datos-de-imagen-de-prueba'),
]);
const JPEG = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.from('jpeg-de-prueba')]);

describe('Project photos (e2e)', () => {
  let app: INestApplication;
  let http: ReturnType<typeof request>;
  let db: DataSource;
  let admin: string;
  let employee: string;
  let projectId: string;
  let otherTenantId: string;
  let otherProjectId: string;
  let storageDir: string;

  const as = (token: string) => ({ Authorization: `Bearer ${token}` });
  const login = async (email: string) =>
    (await http.post('/api/auth/login').send({ email, password: 'Dev12345!' }).expect(200)).body.accessToken as string;
  const photos = (id = projectId) => `/api/projects/${id}/photos`;
  const upload = (file: Buffer, name = 'foto.png', fields: Record<string, string> = {}, id = projectId, token = admin) => {
    let req = http.post(photos(id)).set(as(token)).attach('files', file, name);
    for (const [k, v] of Object.entries(fields)) req = req.field(k, v);
    return req;
  };

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = moduleRef.createNestApplication();
    configureApp(app);
    await app.init();
    http = request(app.getHttpServer());
    db = app.get(DataSource);
    admin = await login('admin@demo.local');
    employee = await login('employee@demo.local');
    storageDir = process.env.FILES_LOCAL_DIR ?? 'storage';

    projectId = (
      await http
        .post('/api/projects')
        .set(as(admin))
        .send({ code: `E2E-PH-${run}`, name: 'Proyecto fotos', client: 'C', owner: 'O', startDate: '2026-10-01', endDate: '2026-11-01' })
        .expect(201)
    ).body.id;

    // Un proyecto de OTRO tenant, para comprobar el aislamiento.
    const [{ id: planId }] = await db.query(`SELECT id FROM plans LIMIT 1`);
    [{ id: otherTenantId }] = await db.query(
      `INSERT INTO tenants (name, slug, plan_id) VALUES ('E2E otro', $1, $2) RETURNING id`,
      [`e2e-ph-${run.toLowerCase()}`, planId],
    );
    [{ id: otherProjectId }] = await db.query(
      `INSERT INTO projects (tenant_id, code, name, client, owner, start_date, end_date)
       VALUES ($1, 'X-1', 'Ajeno', 'C', 'O', '2026-10-01', '2026-11-01') RETURNING id`,
      [otherTenantId],
    );
  });

  afterAll(async () => {
    const stored = await db.query(`SELECT storage_key FROM files WHERE entity_id IN (SELECT id FROM projects WHERE code LIKE $1)`, [`E2E-PH-${run}%`]);
    await db.query(`DELETE FROM files WHERE entity_id IN (SELECT id FROM projects WHERE code LIKE $1)`, [`E2E-PH-${run}%`]);
    await Promise.all(stored.map((r: { storage_key: string }) => rm(join(storageDir, r.storage_key), { force: true })));
    await db.query(`DELETE FROM projects WHERE code LIKE $1`, [`E2E-PH-${run}%`]);
    await db.query(`DELETE FROM files WHERE tenant_id = $1`, [otherTenantId]);
    await db.query(`DELETE FROM tenants WHERE id = $1`, [otherTenantId]);
    await app.close();
  });

  describe('permisos y aislamiento', () => {
    it('401 sin token', () => http.get(photos()).expect(401));

    it('un rol sin projects:update no puede subir (403) pero sí ver', async () => {
      await upload(PNG, 'a.png', {}, projectId, employee).expect(403);
      // El colaborador solo ve los proyectos a los que está asignado.
      await http.get(photos()).set(as(employee)).expect(404);
      await db.query(
        `INSERT INTO project_members (project_id, user_id, tenant_id)
         SELECT p.id, u.id, p.tenant_id FROM projects p, users u WHERE p.id = $1 AND u.email = 'employee@demo.local'`,
        [projectId],
      );
      await http.get(photos()).set(as(employee)).expect(200);
    });

    it('un proyecto de otro tenant no existe para este (404 al listar y al subir)', async () => {
      await http.get(photos(otherProjectId)).set(as(admin)).expect(404);
      await upload(PNG, 'a.png', {}, otherProjectId).expect(404);
    });

    it('404 con un proyecto inexistente', () =>
      http.get(photos('00000000-0000-4000-8000-000000000000')).set(as(admin)).expect(404));
  });

  describe('subida y validación', () => {
    it('sube una foto, guarda el archivo y la deja en la lista con URL firmada', async () => {
      const res = await upload(PNG, 'Fachada ñandú.png', { caption: ' Vista frontal ' }).expect(201);
      const [photo] = res.body;

      expect(photo).toMatchObject({
        entityType: 'project',
        entityId: projectId,
        collection: 'photos',
        fileName: 'Fachada ñandú.png',
        mimeType: 'image/png',
        sizeBytes: PNG.length,
        metadata: { caption: 'Vista frontal' },
      });
      expect(photo.url).toMatch(/^files\/[0-9a-f-]+\/content\?exp=\d+&sig=[0-9a-f]+$/);
      expect(photo).not.toHaveProperty('storageKey');

      const [{ storage_key }] = await db.query(`SELECT storage_key FROM files WHERE id = $1`, [photo.id]);
      expect(storage_key).toContain(`tenant/`);
      expect(existsSync(join(storageDir, storage_key))).toBe(true);

      const list = await http.get(photos()).set(as(admin)).expect(200);
      expect(list.body.map((p: { id: string }) => p.id)).toContain(photo.id);
    });

    it('sube varias a la vez y detecta el formato por el contenido', async () => {
      const res = await http
        .post(photos())
        .set(as(admin))
        .attach('files', PNG, 'uno.png')
        .attach('files', JPEG, 'dos.jpg')
        .expect(201);
      expect(res.body.map((p: { mimeType: string }) => p.mimeType)).toEqual(['image/png', 'image/jpeg']);
    });

    it('415 si el contenido no es una imagen admitida, aunque se llame .png', async () => {
      await upload(Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"/>'), 'truco.png').expect(415);
      await upload(Buffer.from('#!/bin/sh\necho hola'), 'script.png').expect(415);
    });

    it('413 si supera el tamaño máximo', async () => {
      const big = Buffer.concat([PNG, Buffer.alloc(10 * 1024 * 1024)]);
      await upload(big, 'enorme.png').expect(413);
    });

    it('400 sin archivos y 400 con campos no permitidos', async () => {
      await http.post(photos()).set(as(admin)).field('area', 'x').expect(400);
      await upload(PNG, 'a.png', { otro: 'x' }).expect(400);
    });

    it('un fallo no deja archivos huérfanos en disco', async () => {
      const before = await db.query(`SELECT count(*)::int AS n FROM files`);
      await upload(Buffer.from('no-imagen'), 'x.png').expect(415);
      expect((await db.query(`SELECT count(*)::int AS n FROM files`))[0].n).toBe(before[0].n);
    });

    it('un proyecto archivado no admite fotos nuevas', async () => {
      const archived = (
        await http
          .post('/api/projects')
          .set(as(admin))
          .send({ code: `E2E-PH-${run}-A`, name: 'Archivado', client: 'C', owner: 'O', startDate: '2026-10-01', endDate: '2026-11-01' })
          .expect(201)
      ).body.id;
      await http.delete(`/api/projects/${archived}`).set(as(admin)).expect(200);
      await upload(PNG, 'a.png', {}, archived).expect(404);
    });
  });

  describe('cuota del plan', () => {
    it('409 si la subida excede el almacenamiento del plan', async () => {
      const [{ planId, original }] = await db.query(
        `SELECT p.id AS "planId", p.storage_limit_bytes::text AS original
           FROM tenants t JOIN plans p ON p.id = t.plan_id JOIN users u ON u.email = 'admin@demo.local'
           JOIN tenant_users tu ON tu.user_id = u.id AND tu.tenant_id = t.id LIMIT 1`,
      );
      const [{ used }] = await db.query(
        `SELECT COALESCE(sum(f.file_size_bytes), 0)::text AS used FROM files f
           JOIN tenant_users tu ON tu.tenant_id = f.tenant_id JOIN users u ON u.id = tu.user_id AND u.email = 'admin@demo.local'`,
      );
      try {
        await db.query(`UPDATE plans SET storage_limit_bytes = $2 WHERE id = $1`, [planId, Number(used) + 5]);
        const res = await upload(PNG, 'cuota.png').expect(409);
        expect(res.body.message).toContain('almacenamiento');
      } finally {
        await db.query(`UPDATE plans SET storage_limit_bytes = $2 WHERE id = $1`, [planId, original]);
      }
    });
  });

  describe('entrega por URL firmada', () => {
    let url: string;
    let id: string;

    beforeAll(async () => {
      const [photo] = (await upload(PNG, 'entrega.png').expect(201)).body;
      url = `/api/${photo.url}`;
      id = photo.id;
    });

    it('sirve la imagen sin token de sesión, con cabeceras seguras', async () => {
      const res = await http.get(url).expect(200);
      expect(res.headers['content-type']).toBe('image/png');
      expect(res.headers['x-content-type-options']).toBe('nosniff');
      expect(res.headers['cross-origin-resource-policy']).toBe('cross-origin');
      expect(Buffer.compare(res.body, PNG)).toBe(0);
    });

    it('404 con firma alterada, expiración alterada o sin firma', async () => {
      await http.get(url.replace(/sig=[0-9a-f]/, (m) => (m.endsWith('0') ? 'sig=1' : 'sig=0'))).expect(404);
      await http.get(url.replace(/exp=\d+/, 'exp=9999999999')).expect(404);
      await http.get(`/api/files/${id}/content`).expect(404);
    });

    it('404 con una URL ya expirada', async () => {
      const signer = app.get(FileUrlSigner);
      const expired = `/api/${signer.sign(id, Date.now() - 3600_000)}`;
      await http.get(expired).expect(404);
    });
  });

  describe('edición y borrado', () => {
    let fileId: string;
    let storageKey: string;

    beforeAll(async () => {
      fileId = (await upload(PNG, 'editar.png', { caption: 'Nivel 1' }).expect(201)).body[0].id;
      [{ storage_key: storageKey }] = await db.query(`SELECT storage_key FROM files WHERE id = $1`, [fileId]);
    });

    it('cambia y quita datos descriptivos', async () => {
      const set = await http.patch(`${photos()}/${fileId}`).set(as(admin)).send({ caption: 'Detalle' }).expect(200);
      expect(set.body.metadata).toEqual({ caption: 'Detalle' });
      const cleared = await http.patch(`${photos()}/${fileId}`).set(as(admin)).send({ caption: null }).expect(200);
      expect(cleared.body.metadata).toEqual({});
    });

    it('no permite tocar un archivo desde otro proyecto (404)', async () => {
      await http.patch(`${photos(otherProjectId)}/${fileId}`).set(as(admin)).send({ caption: 'x' }).expect(404);
      await http.delete(`${photos(otherProjectId)}/${fileId}`).set(as(admin)).expect(404);
    });

    it('borra la fila y el archivo, y la URL deja de servir', async () => {
      await http.delete(`${photos()}/${fileId}`).set(as(employee)).expect(403);
      await http.delete(`${photos()}/${fileId}`).set(as(admin)).expect(204);

      expect(await db.query(`SELECT 1 FROM files WHERE id = $1`, [fileId])).toHaveLength(0);
      expect(existsSync(join(storageDir, storageKey))).toBe(false);
      await http.delete(`${photos()}/${fileId}`).set(as(admin)).expect(404);
    });
  });

  it('deja auditoría de subidas y borrados', async () => {
    const rows = await db.query(
      `SELECT DISTINCT action FROM audit_log WHERE entity_id = $1 AND action LIKE 'file.%'`,
      [projectId],
    );
    expect(rows.map((r: { action: string }) => r.action).sort()).toEqual(['file.deleted', 'file.updated', 'file.uploaded']);
  });
});
