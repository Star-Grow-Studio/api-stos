import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { DataSource } from 'typeorm';

import { AppModule } from '../src/app.module';
import { configureApp } from '../src/app.setup';
import { joinDemo } from './demo-groups';
import { WeeklyDigest } from '../src/modules/assignments/weekly-digest.service';
import { codeAt } from '../src/modules/auth/totp';

const DEV_PASSWORD = 'Dev12345!';
const EMAIL = 'seguridad.e2e@demo.local';
const PASSWORD = 'Clave-segura-e2e-2026';

describe('Seguridad de la cuenta (e2e)', () => {
  let app: INestApplication;
  let db: DataSource;
  let http: ReturnType<typeof request>;

  // Una IP distinta por intento: aquí no se prueba el límite de peticiones.
  let requests = 0;
  const ip = () => `10.9.0.${++requests}`;
  const step = () => Math.floor(Date.now() / 1000 / 30);
  const cleanup = async () => {
    await db.query(`DELETE FROM tenant_users WHERE user_id IN (SELECT id FROM users WHERE email = $1)`, [EMAIL]);
    await db.query(`DELETE FROM users WHERE email = $1`, [EMAIL]);
  };

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = moduleRef.createNestApplication();
    configureApp(app);
    await app.init();
    db = app.get(DataSource);
    http = request(app.getHttpServer());
    await cleanup();
    const argon2 = await import('argon2');
    const [{ id }] = await db.query(
      `INSERT INTO users (email, password_hash, first_name, last_name) VALUES ($1, $2, 'Sara', 'E2E') RETURNING id`,
      [EMAIL, await argon2.hash(PASSWORD)],
    );
    await joinDemo(db, id, 'Colaboradores');
  });

  afterAll(async () => {
    await cleanup();
    await app.close();
  });

  it('lista las sesiones y permite cerrar las demás sin afectar la actual', async () => {
    const login = (agent: string) =>
      http.post('/api/auth/login').set('X-Forwarded-For', ip()).set('User-Agent', agent).send({ email: EMAIL, password: PASSWORD }).expect(200);
    const phone = (await login('Telefono')).body;
    const laptop = (await login('Portatil')).body;
    const auth = { Authorization: `Bearer ${laptop.accessToken}` };

    const list = (await http.get('/api/auth/sessions').set(auth).expect(200)).body;
    expect(list[0]).toMatchObject({ current: true, userAgent: 'Portatil' });
    expect(list.map((s: { userAgent: string }) => s.userAgent)).toContain('Telefono');

    await http.post('/api/auth/sessions/revoke-others').set(auth).expect(204);
    await http.post('/api/auth/refresh').send({ refreshToken: phone.refreshToken }).expect(401);
    // Cerrarla a mano no cuenta como robo: la actual sigue viva.
    await http.post('/api/auth/refresh').send({ refreshToken: laptop.refreshToken }).expect(200);
  });

  it('guarda las preferencias de cada quien y descarta lo que no existe', async () => {
    const session = (await http.post('/api/auth/login').set('X-Forwarded-For', ip()).send({ email: EMAIL, password: PASSWORD }).expect(200)).body;
    const auth = { Authorization: `Bearer ${session.accessToken}` };
    const initial = (await http.get('/api/me/preferences').set(auth).expect(200)).body;
    const saved = await http.put('/api/me/preferences').set(auth).send({
      ...initial,
      timezone: 'Marte/Olimpo',
      dateFormat: 'YYYY-MM-DD',
      notifications: { ...initial.notifications, assignments: { email: true, push: false }, otra: { email: true } },
    }).expect(200);
    expect(saved.body).toMatchObject({ timezone: 'America/Bogota', dateFormat: 'YYYY-MM-DD' });
    expect(saved.body.notifications.assignments).toEqual({ email: true, push: false });
    expect(saved.body.notifications.otra).toBeUndefined();
    expect((await app.get(WeeklyDigest).send())).toBeGreaterThanOrEqual(0);
  });

  it('con dos pasos activos la contraseña sola no basta y cada código sirve una vez', async () => {
    const session = (await http.post('/api/auth/login').set('X-Forwarded-For', ip()).send({ email: EMAIL, password: PASSWORD }).expect(200)).body;
    const auth = { Authorization: `Bearer ${session.accessToken}` };

    await http.post('/api/auth/2fa/setup').set(auth).send({ password: 'mala' }).expect(400);
    const setup = (await http.post('/api/auth/2fa/setup').set(auth).send({ password: PASSWORD }).expect(200)).body;
    expect(setup.qr).toContain('data:image/png');
    const enabled = (
      await http.post('/api/auth/2fa/enable').set(auth).send({ code: codeAt(setup.secret, step() - 1) }).expect(200)
    ).body;
    expect(enabled.recoveryCodes).toHaveLength(8);

    const first = (await http.post('/api/auth/login').set('X-Forwarded-For', ip()).send({ email: EMAIL, password: PASSWORD }).expect(200)).body;
    expect(first.accessToken).toBeUndefined();
    const challenge = first.twoFactorChallenge;
    await http.get('/api/auth/sessions').set({ Authorization: `Bearer ${challenge}` }).expect(401);

    const code = codeAt(setup.secret, step());
    await http.post('/api/auth/login/2fa').set('X-Forwarded-For', ip()).send({ challenge, code }).expect(200);
    await http.post('/api/auth/login/2fa').set('X-Forwarded-For', ip()).send({ challenge, code }).expect(401);
    const [recovery] = enabled.recoveryCodes;
    await http.post('/api/auth/login/2fa').set('X-Forwarded-For', ip()).send({ challenge, code: recovery }).expect(200);
    await http.post('/api/auth/login/2fa').set('X-Forwarded-For', ip()).send({ challenge, code: recovery }).expect(401);

    await http.post('/api/auth/2fa/disable').set(auth)
      .send({ password: PASSWORD, code: enabled.recoveryCodes[1] }).expect(204);
  });
});
