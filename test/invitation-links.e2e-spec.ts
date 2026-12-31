import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { DataSource } from 'typeorm';

import { AppModule } from '../src/app.module';
import { configureApp } from '../src/app.setup';
import { MailService } from '../src/modules/mail/mail.service';

/** Enlaces para entregar a mano mientras no hay correo. Lo creado se elimina al terminar. */
const run = Date.now().toString(36);
const DOMAIN = `@enlaces-${run}.local`;
const PASSWORD = 'Dev12345!';

describe('Enlace de invitación sin correo (e2e)', () => {
  let app: INestApplication;
  let http: ReturnType<typeof request>;
  let db: DataSource;
  let admin: Record<string, string>;
  let lead: Record<string, string>;
  let employee: Record<string, string>;
  let groups: { id: string; name: string }[];
  let calls = 0;

  const login = async (who: string) => ({
    Authorization: `Bearer ${
      (await http.post('/api/auth/login').set('X-Forwarded-For', `10.8.0.${++calls}`)
        .send({ email: `${who}@demo.local`, password: PASSWORD }).expect(200)).body.accessToken
    }`,
  });
  const invite = async (group: string) => {
    const email = `p${++calls}${DOMAIN}`;
    const groupIds = [groups.find((g) => g.name === group)!.id];
    const { body } = await http.post('/api/users/invitations').set(admin).send({ email, groupIds }).expect(201);
    return body as { id: string; email: string; emailSent: boolean };
  };
  const link = (id: string, who = admin) => http.post(`/api/users/invitations/${id}/link`).set(who).send({});
  const tracked = async (id: string) => {
    const { body } = await http.get('/api/users/invitations/tracking').set(admin).expect(200);
    return { emailAvailable: body.emailAvailable, ...body.items.find((i: { id: string }) => i.id === id) };
  };
  const tokenOf = (path: string) => path.split('#token=')[1];
  const accept = (token: string) =>
    http.post('/api/auth/invitations/accept').set('X-Forwarded-For', `10.8.1.${++calls}`)
      .send({ token, password: 'Clave-Segura-2027!', firstName: 'Eva', lastName: `Ríos${run}` });

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = moduleRef.createNestApplication();
    configureApp(app);
    await app.init();
    http = request(app.getHttpServer());
    db = app.get(DataSource);
    [admin, lead, employee] = [await login('admin'), await login('lead'), await login('employee')];
    ({ groups } = (await http.get('/api/groups').set(admin).expect(200)).body);
  });

  afterAll(async () => {
    await db.query(`DELETE FROM invitations WHERE email LIKE $1`, [`%${DOMAIN}`]);
    await db.query(`DELETE FROM tenant_users WHERE user_id IN (SELECT id FROM users WHERE email LIKE $1)`, [`%${DOMAIN}`]);
    await db.query(`DELETE FROM audit_log WHERE actor_id IN (SELECT id FROM users WHERE email LIKE $1)`, [`%${DOMAIN}`]);
    await db.query(`DELETE FROM users WHERE email LIKE $1`, [`%${DOMAIN}`]);
    await app.close();
  });

  it('no dice que envió el correo; el enlace sirve y el anterior deja de servir', async () => {
    const inv = await invite('Colaboradores');
    expect(inv.emailSent).toBe(false);
    expect(await tracked(inv.id)).toMatchObject({ emailAvailable: false, status: 'failed', sends: 0, canCopyLink: true });

    const first = (await link(inv.id).expect(200)).body.path as string;
    const second = (await link(inv.id).expect(200)).body.path as string;
    expect(first).toMatch(/^\/accept-invitation#token=/);
    expect(await tracked(inv.id)).toMatchObject({ status: 'link', linkAt: expect.any(String), sends: 0 });

    await accept(tokenOf(first)).expect(400);
    await accept(tokenOf(second)).expect(200);
    await link(inv.id).expect(404);
    expect(await tracked(inv.id)).toMatchObject({ status: 'accepted', canCopyLink: false });
  });

  it('solo lo obtiene quien puede invitar a esos grupos', async () => {
    const inv = await invite('Administradores');
    await link(inv.id, employee).expect(403);
    await link(inv.id, lead).expect(403);
    await http.post(`/api/users/invitations/${inv.id}/link`).expect(401);
    await link((await invite('Colaboradores')).id, lead).expect(200);
  });

  it('con el correo funcionando se apaga, salvo para la que no salió', async () => {
    const inv = await invite('Colaboradores');
    const mail = app.get(MailService);
    const original = mail.available;
    mail.available = () => Promise.resolve(true);
    try {
      expect(await tracked(inv.id)).toMatchObject({ emailAvailable: true, canCopyLink: true });
      await db.query(`INSERT INTO invitation_events (invitation_id, type) VALUES ($1, 'sent')`, [inv.id]);
      expect(await tracked(inv.id)).toMatchObject({ canCopyLink: false, status: 'sent' });
      expect((await link(inv.id).expect(409)).body.code).toBe('EMAIL_AVAILABLE');
    } finally {
      mail.available = original;
    }
  });
});
