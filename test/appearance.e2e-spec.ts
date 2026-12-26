import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { DataSource } from 'typeorm';
import { AppModule } from '../src/app.module';
import { configureApp } from '../src/app.setup';

describe('Apariencia de la empresa (e2e)', () => {
  let app: INestApplication;
  let db: DataSource;
  let http: ReturnType<typeof request>;
  let admin: string;
  let employee: string;
  let tenant: { id: string; slug: string };
  let before: { primary_color: string | null; theme_mode: string } | undefined;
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
    [tenant] = await db.query(
      `SELECT t.id, t.slug FROM tenants t JOIN tenant_users tu ON tu.tenant_id = t.id
         JOIN users u ON u.id = tu.user_id WHERE u.email = 'admin@demo.local' LIMIT 1`,
    );
    // Se trabaja sobre la empresa de demostración: se guarda lo que había para devolverlo.
    [before] = await db.query(`SELECT primary_color, theme_mode FROM tenant_settings WHERE tenant_id = $1`, [tenant.id]);
  });

  afterAll(async () => {
    await db.query(`UPDATE tenant_settings SET primary_color = $2, theme_mode = $3 WHERE tenant_id = $1`, [
      tenant.id,
      before?.primary_color ?? null,
      before?.theme_mode ?? 'system',
    ]);
    await app.close();
  });

  it('quien administra cambia el color y el tema, y la configuración pública los refleja', async () => {
    const saved = await http.put('/api/settings/appearance').set(as(admin))
      .send({ primaryColor: '#0f766e', themeMode: 'dark' }).expect(200);
    expect(saved.body).toEqual({ primaryColor: '#0F766E', themeMode: 'dark' });

    const config = await http.get(`/api/tenants/${tenant.slug}/config`).expect(200);
    expect(config.body.branding.colors.primary).toBe('#0F766E');
    expect(config.body.branding.themeMode).toBe('dark');

    // `null` vuelve al color de la plataforma.
    const reset = await http.put('/api/settings/appearance').set(as(admin))
      .send({ primaryColor: null, themeMode: 'system' }).expect(200);
    expect(reset.body).toEqual({ primaryColor: null, themeMode: 'system' });
  });

  it('valida el color y el tema', async () => {
    await http.put('/api/settings/appearance').set(as(admin)).send({ primaryColor: 'rojo', themeMode: 'dark' }).expect(400);
    await http.put('/api/settings/appearance').set(as(admin)).send({ primaryColor: '#112233', themeMode: 'azul' }).expect(400);
  });

  it('un colaborador no puede cambiarla', async () => {
    await http.put('/api/settings/appearance').set(as(employee))
      .send({ primaryColor: '#112233', themeMode: 'light' }).expect(403);
  });
});
