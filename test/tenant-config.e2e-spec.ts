import { Test, TestingModule } from '@nestjs/testing';
import { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { App } from 'supertest/types';
import { DataSource } from 'typeorm';
import { AppModule } from './../src/app.module';
import { configureApp } from './../src/app.setup';

/** Configuración pública del tenant: la que pide el frontend antes del login. */
describe('GET /api/tenants/:slug/config (e2e)', () => {
  let app: INestApplication<App>;
  let db: DataSource;

  beforeAll(async () => {
    const moduleFixture: TestingModule = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = moduleFixture.createNestApplication();
    configureApp(app);
    await app.init();
    db = app.get(DataSource);
  });

  afterAll(async () => {
    await app.close();
  });

  it('responde sin sesión con identidad, marca, módulos y ajustes', async () => {
    const [tenant] = await db.query(`SELECT slug FROM tenants WHERE status = 'active' ORDER BY created_at LIMIT 1`);
    const res = await request(app.getHttpServer()).get(`/api/tenants/${tenant.slug.toUpperCase()}/config`).expect(200);

    expect(res.body.tenant).toMatchObject({ slug: tenant.slug, status: 'active' });
    expect(res.body.branding.colors.primary).toMatch(/^#/);
    expect(res.body.settings).toMatchObject({ locale: expect.any(String), timezone: expect.any(String) });
    expect(typeof res.body.features).toBe('object');
    // Nada de datos internos del tenant.
    expect(res.body.tenant).not.toHaveProperty('contactEmail');
    expect(res.body).not.toHaveProperty('limits');
  });

  it('un tenant inexistente responde 404', () => {
    return request(app.getHttpServer()).get('/api/tenants/no-existe-este-tenant/config').expect(404);
  });
});
