import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { DataSource } from 'typeorm';
import { AppModule } from '../src/app.module';
import { configureApp } from '../src/app.setup';

const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==',
  'base64',
);

describe('Configuración (e2e)', () => {
  let app: INestApplication;
  let db: DataSource;
  let http: ReturnType<typeof request>;
  let admin: string;
  let employee: string;
  let employeeId: string;
  let projectId: string;
  let tenant: Record<string, unknown>;
  let settings: Record<string, unknown> | undefined;
  let profile: Record<string, unknown>;
  const run = Date.now().toString(36).toUpperCase();
  const as = (token: string) => ({ Authorization: `Bearer ${token}` });
  const login = async (email: string) =>
    (await http.post('/api/auth/login').send({ email, password: 'Dev12345!' })).body.accessToken as string;

  beforeAll(async () => {
    const module = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = module.createNestApplication();
    configureApp(app);
    await app.init();
    db = app.get(DataSource);
    http = request(app.getHttpServer());
    admin = await login('admin@demo.local');
    employee = await login('employee@demo.local');
    [profile] = await db.query(
      `SELECT id, first_name, last_name, phone, job_title, specialty, location, avatar_url
         FROM users WHERE email = 'employee@demo.local'`,
    );
    employeeId = profile.id as string;
    // Se trabaja sobre la empresa de demostración: se guarda lo que había para devolverlo.
    [tenant] = await db.query(
      `SELECT t.id, t.name, t.tax_id, t.registry_number, t.contact_email, t.phone, t.address, t.city
         FROM tenants t JOIN tenant_users tu ON tu.tenant_id = t.id WHERE tu.user_id = $1 LIMIT 1`,
      [employeeId],
    );
    [settings] = await db.query(`SELECT operations, logo_url FROM tenant_settings WHERE tenant_id = $1`, [tenant.id]);
    projectId = (
      await http.post('/api/projects').set(as(admin))
        .send({ code: `E2E-CF-${run}`, name: 'Reglas', client: 'C', owner: 'O', startDate: '2026-10-01', endDate: '2026-11-01' })
        .expect(201)
    ).body.id;
    await http.put(`/api/projects/${projectId}/location`).set(as(admin))
      .send({ latitude: 10.99, longitude: -74.8, radiusMeters: 150 }).expect(200);
  });

  afterAll(async () => {
    await db.query(
      `DELETE FROM files WHERE entity_type = 'assignment' AND entity_id IN (SELECT id FROM assignments WHERE project_id = $1)`,
      [projectId],
    );
    await db.query(`DELETE FROM assignments WHERE project_id = $1`, [projectId]);
    await db.query(`DELETE FROM projects WHERE id = $1`, [projectId]);
    await db.query(
      `UPDATE tenants SET name = $2, tax_id = $3, registry_number = $4, contact_email = $5, phone = $6,
              address = $7, city = $8 WHERE id = $1`,
      [tenant.id, tenant.name, tenant.tax_id, tenant.registry_number, tenant.contact_email, tenant.phone,
        tenant.address, tenant.city],
    );
    await db.query(`UPDATE tenant_settings SET operations = $2, logo_url = $3 WHERE tenant_id = $1`, [
      tenant.id,
      JSON.stringify(settings?.operations ?? {}),
      settings?.logo_url ?? null,
    ]);
    await db.query(
      `UPDATE users SET first_name = $2, last_name = $3, phone = $4, job_title = $5, specialty = $6,
              location = $7, avatar_url = $8 WHERE id = $1`,
      [employeeId, profile.first_name, profile.last_name, profile.phone, profile.job_title, profile.specialty,
        profile.location, profile.avatar_url],
    );
    await app.close();
  });

  it('cada quien edita su perfil', async () => {
    const changes = { firstName: 'Ana', lastName: 'Ruiz', phone: '300', avatarUrl: 'data:image/png;base64,AAAA' };
    await http.patch('/api/me').set(as(employee)).send(changes).expect(200);
    const me = (await http.get('/api/me').set(as(employee)).expect(200)).body;
    expect(me).toMatchObject(changes);
    // El correo no se puede cambiar por aquí y la foto debe ser una imagen.
    await http.patch('/api/me').set(as(employee)).send({ ...changes, email: 'x@y.co' }).expect(400);
    await http.patch('/api/me').set(as(employee)).send({ ...changes, avatarUrl: 'javascript:alert(1)' }).expect(400);
  });

  it('solo quien administra cambia los datos de la empresa', async () => {
    await http.get('/api/settings/organization').set(as(employee)).expect(403);
    const data = { name: 'Empresa Prueba', taxId: '900.1', contactEmail: '', city: 'Cali' };
    await http.put('/api/settings/organization').set(as(employee)).send(data).expect(403);
    const saved = (await http.put('/api/settings/organization').set(as(admin)).send(data).expect(200)).body;
    expect(saved).toMatchObject({ name: 'Empresa Prueba', taxId: '900.1', contactEmail: null, city: 'Cali' });
    expect(saved.maxUsers).toBeGreaterThan(0);
  });

  it('las reglas de operación gobiernan las asignaciones', async () => {
    const rules = {
      minEvidences: 1,
      maxEvidences: 1,
      maxGpsErrorM: 50,
      requireLocationToStart: true,
      requireLocationToComplete: true,
      autoResolveRequest: true,
      autoApproveEvidence: true,
    };
    await http.put('/api/settings/operations').set(as(employee)).send(rules).expect(403);
    await http.put('/api/settings/operations').set(as(admin)).send({ ...rules, minEvidences: 2 }).expect(400);
    await http.put('/api/settings/operations').set(as(admin)).send(rules).expect(200);

    const { id } = (
      await http.post('/api/assignments').set(as(admin))
        .send({ projectId, assigneeId: employeeId, title: 'Revisar', priority: 'Media', dueDate: '2030-01-01' })
        .expect(201)
    ).body;
    const one = `/api/assignments/${id}`;
    const here = { latitude: 10.99, longitude: -74.8, accuracy: 10 };
    const away = { ...here, latitude: 11.2 };

    await http.post(`${one}/start`).set(as(employee)).expect(400);
    await http.post(`${one}/start`).set(as(employee)).send(away).expect(403);
    await http.post(`${one}/start`).set(as(employee)).send({ ...here, accuracy: 80 }).expect(403);
    const started = (await http.post(`${one}/start`).set(as(employee)).send(here).expect(200)).body;
    expect(started.rules).toMatchObject(rules);

    for (const task of started.tasks) {
      await http.patch(`${one}/tasks/${task.id}`).set(as(employee)).send({ completed: true }).expect(200);
    }

    const upload = () =>
      http.post(`${one}/evidences`).set(as(employee))
        .field('latitude', '10.99').field('longitude', '-74.8').field('accuracy', '10')
        .attach('file', PNG, 'e.png');
    const closing = { ...here, comment: 'Trabajo finalizado sin novedades' };
    await http.post(`${one}/complete`).set(as(employee)).send(closing).expect(409);
    await upload().expect(201);
    await upload().expect(409);
    await http.post(`${one}/complete`).set(as(employee)).send({ ...away, comment: closing.comment }).expect(403);
    await http.post(`${one}/complete`).set(as(employee)).send(closing).expect(200);
  });
});
