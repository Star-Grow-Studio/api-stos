import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { DataSource } from 'typeorm';

import { AppModule } from '../src/app.module';
import { configureApp } from '../src/app.setup';
import { joinDemo } from './demo-groups';

const PASSWORD = 'Dev12345!';
const DOMAIN = '@grupos-e2e.local';

interface Group {
  id: string;
  name: string;
  isAdmin: boolean;
  permissions: string[];
  assignableGroupIds: string[];
  memberIds: string[];
  editable: boolean;
  assignable: boolean;
}

describe('Grupos de permisos (e2e)', () => {
  let app: INestApplication;
  let db: DataSource;
  let http: ReturnType<typeof request>;
  let admin: Record<string, string>;
  let lead: Record<string, string>;
  let worker: Record<string, string>;
  let workerId: string;
  let groups: Group[];
  const run = Date.now().toString(36);
  let requests = 0;

  const login = async (email: string) => ({
    Authorization: `Bearer ${
      (await http.post('/api/auth/login').set('X-Forwarded-For', `10.7.0.${++requests}`)
        .send({ email, password: PASSWORD }).expect(200)).body.accessToken
    }`,
  });
  const read = async (who = admin) => (await http.get('/api/groups').set(who).expect(200)).body as { groups: Group[]; canCreate: boolean };
  const named = (name: string, from = groups) => from.find((g) => g.name === name)!;
  const mine = async (who: Record<string, string>) =>
    (await http.get('/api/me/access').set(who).expect(200)).body.permissions as string[];
  const create = async (name: string, permissions: string[], extra: object = {}, who = admin) => {
    const { body } = await http.post('/api/groups').set(who).send({ name: `${name} ${run}`, permissions, ...extra }).expect(201);
    return named(`${name} ${run}`, body.groups);
  };
  const cleanup = async () => {
    await db.query(`DELETE FROM assignments WHERE project_id IN (SELECT id FROM projects WHERE code LIKE 'E2E-GR-%')`);
    await db.query(`DELETE FROM projects WHERE code LIKE 'E2E-GR-%'`);
    await db.query(`DELETE FROM invitations WHERE email LIKE $1`, [`%${DOMAIN}`]);
    await db.query(`DELETE FROM tenant_users WHERE user_id IN (SELECT id FROM users WHERE email LIKE $1)`, [`%${DOMAIN}`]);
    await db.query(`DELETE FROM audit_log WHERE actor_id IN (SELECT id FROM users WHERE email LIKE $1)`, [`%${DOMAIN}`]);
    await db.query(`DELETE FROM users WHERE email LIKE $1`, [`%${DOMAIN}`]);
    await db.query(`DELETE FROM permission_groups WHERE name LIKE $1`, [`% ${run}`]);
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
    [{ id: workerId }] = await db.query(
      `INSERT INTO users (email, password_hash, first_name, last_name) VALUES ($1, $2, 'Gabi', 'E2E') RETURNING id`,
      [`gabi${DOMAIN}`, await argon2.hash(PASSWORD)],
    );
    await joinDemo(db, workerId, 'Colaboradores');
    admin = await login('admin@demo.local');
    lead = await login('lead@demo.local');
    worker = await login(`gabi${DOMAIN}`);
    ({ groups } = await read());
  });

  afterAll(async () => {
    await cleanup();
    await app.close();
  });

  it('suma los permisos de varios grupos y los aplica de inmediato', async () => {
    expect(await mine(worker)).not.toContain('reports:read');
    const reader = await create('Lectores', ['reports:read']);
    await http.put(`/api/users/${workerId}/groups`).set(admin)
      .send({ groupIds: [named('Colaboradores').id, reader.id] }).expect(200);
    expect(await mine(worker)).toEqual(expect.arrayContaining(['reports:read', 'evidence:upload']));

    await http.patch(`/api/groups/${reader.id}`).set(admin).send({ permissions: ['reports:read', 'reports:export'] }).expect(200);
    expect(await mine(worker)).toContain('reports:export');

    await http.put(`/api/groups/${reader.id}/members`).set(admin).send({ remove: [workerId] }).expect(200);
    expect(await mine(worker)).not.toContain('reports:read');
  });

  it('deja sin acceso a nada, pero dentro, a quien no tiene grupo', async () => {
    await http.put(`/api/users/${workerId}/groups`).set(admin).send({ groupIds: [] }).expect(200);
    expect(await mine(worker)).toEqual([]);
    await http.get('/api/projects').set(worker).expect(403);
    expect((await http.get('/api/me').set(worker).expect(200)).body).toMatchObject({ groups: [], role: { name: 'Sin grupo' } });
    await http.put(`/api/users/${workerId}/groups`).set(admin).send({ groupIds: [named('Colaboradores').id] }).expect(200);
  });

  it('protege el grupo de administradores', async () => {
    const admins = named('Administradores');
    await http.patch(`/api/groups/${admins.id}`).set(admin).send({ permissions: [] }).expect(400);
    await http.delete(`/api/groups/${admins.id}`).set(admin).expect(400);
    await http.put(`/api/groups/${admins.id}/members`).set(lead).send({ add: [workerId] }).expect(403);
    await http.post('/api/groups').set(admin)
      .send({ name: `Trampa ${run}`, permissions: [], assignableGroupIds: [admins.id] }).expect(400);
  });

  it('el líder invita solo a los grupos que le autorizaron', async () => {
    const invite = (who: Record<string, string>, email: string, groupId: string) =>
      http.post('/api/users/invitations').set(who).send({ email: `${email}${DOMAIN}`, groupIds: [groupId] });
    await invite(lead, 'uno', named('Colaboradores').id).expect(201);
    await invite(lead, 'dos', named('Administradores').id).expect(403);
    await invite(lead, 'tres', named('Responsables de proyecto').id).expect(403);
    await invite(worker, 'cuatro', named('Colaboradores').id).expect(403);
    await http.delete(`/api/groups/${named('Colaboradores').id}`).set(admin).expect(409);
  });

  it('quien recibe permiso para configurar grupos no puede dar más de lo que tiene', async () => {
    await http.post('/api/groups').set(worker).send({ name: `No ${run}`, permissions: [] }).expect(403);
    const managers = await create('Configuradores', ['users:manage-groups', 'users:read', 'evidence:read']);
    await http.put(`/api/groups/${managers.id}/members`).set(admin).send({ add: [workerId] }).expect(200);

    const own = await create('Propio', ['evidence:read'], {}, worker);
    expect(own.editable).toBe(true);
    for (const permissions of [['reports:export'], ['users:manage-groups']]) {
      await http.patch(`/api/groups/${own.id}`).set(worker).send({ permissions }).expect(403);
    }
    await http.patch(`/api/groups/${managers.id}`).set(worker).send({ name: 'Otro' }).expect(403);
    await http.patch(`/api/groups/${named('Líderes de equipo').id}`).set(worker).send({ permissions: [] }).expect(403);
    await http.patch(`/api/groups/${own.id}`).set(worker)
      .send({ assignableGroupIds: [named('Líderes de equipo').id] }).expect(403);
    await http.delete(`/api/groups/${own.id}`).set(worker).expect(204);
    await http.put(`/api/groups/${managers.id}/members`).set(admin).send({ remove: [workerId] }).expect(200);
  });

  it('los permisos valen solo en los proyectos del grupo, y cada acción por separado', async () => {
    const project = async (suffix: string) => {
      const code = `E2E-GR-${run}${suffix}`;
      const body = { code, name: code, client: 'C', owner: 'O', startDate: '2026-10-01', endDate: '2027-11-01' };
      return (await http.post('/api/projects').set(admin).send(body).expect(201)).body.id as string;
    };
    const [inside, outside] = [await project('A'), await project('B')];
    const site = { latitude: 4.6, longitude: -74.1 };
    await db.query(`UPDATE projects SET latitude = $2, longitude = $3 WHERE id = ANY($1)`, [
      [inside, outside], site.latitude, site.longitude,
    ]);
    const fieldWorker = (await db.query(`SELECT id FROM users WHERE email = 'employee@demo.local'`))[0].id as string;
    const work = (projectId: string, title: string) => ({
      projectId, assigneeId: fieldWorker, title, priority: 'Media', dueDate: '2027-10-01', tasks: ['Revisar'],
    });
    const make = async (projectId: string) =>
      (await http.post('/api/assignments').set(admin).send(work(projectId, 'Trabajo ajeno'))
        .expect(201)).body.id as string;
    const [near, far] = [await make(inside), await make(outside)];

    const view = ['projects:read', 'projects:portfolio', 'assignments:read', 'assignments:read-all'];
    const auditors = await create('Auditores', view, { projectIds: [inside] });
    await http.put(`/api/users/${workerId}/groups`).set(admin).send({ groupIds: [auditors.id] }).expect(200);
    const seen = async (path: string) => {
      const { body } = await http.get(path).set(worker).expect(200);
      return (body.items ?? body).map((x: { id: string }) => x.id) as string[];
    };
    expect(await seen('/api/projects')).toEqual([inside]);
    expect(await seen('/api/assignments')).toEqual([near]);
    await http.get(`/api/projects/${outside}`).set(worker).expect(404);
    await http.get(`/api/assignments/${far}`).set(worker).expect(404);

    // Puede agregar, pero no editar ni cancelar, y solo en su proyecto.
    await http.patch(`/api/groups/${auditors.id}`).set(admin).send({ permissions: [...view, 'assignments:create'] }).expect(200);
    await http.post('/api/assignments').set(worker).send(work(inside, 'Trabajo propio')).expect(201);
    await http.post('/api/assignments').set(worker).send(work(outside, 'Trabajo propio')).expect(403);
    await http.post(`/api/assignments/${near}/tasks`).set(worker).send({ title: 'Otra tarea' }).expect(403);
    await http.post(`/api/assignments/${near}/cancel`).set(worker).send({ reason: 'Ya no se hace' }).expect(403);

    // Tampoco lleva permisos a proyectos que no alcanza.
    await http.patch(`/api/groups/${auditors.id}`).set(admin)
      .send({ permissions: [...view, 'users:manage-groups'] }).expect(200);
    for (const extra of [{ projectIds: [outside] }, { allProjects: true }]) {
      await http.post('/api/groups').set(worker).send({ name: `Escala ${run}`, permissions: view, ...extra }).expect(403);
    }

    await http.patch(`/api/groups/${auditors.id}`).set(admin).send({ allProjects: true, permissions: view }).expect(200);
    expect(await seen('/api/projects')).toEqual(expect.arrayContaining([inside, outside]));
    await http.put(`/api/users/${workerId}/groups`).set(admin).send({ groupIds: [named('Colaboradores').id] }).expect(200);
  });

  it('no gestiona a quien está en un grupo fuera de su alcance', async () => {
    const owners = named('Responsables de proyecto');
    await http.put(`/api/groups/${owners.id}/members`).set(admin).send({ add: [workerId] }).expect(200);
    await http.post(`/api/users/${workerId}/deactivate`).set(lead).expect(403);
    await http.put(`/api/users/${workerId}/groups`).set(lead).send({ groupIds: [named('Colaboradores').id] }).expect(403);
    await http.put(`/api/groups/${owners.id}/members`).set(admin).send({ remove: [workerId] }).expect(200);
    await http.post(`/api/users/${workerId}/deactivate`).set(lead).expect(200);
    await http.post(`/api/users/${workerId}/reactivate`).set(lead).expect(200);
  });

  it('nadie cambia sus propios grupos ni usa grupos de otra empresa', async () => {
    const me = (await http.get('/api/me').set(admin).expect(200)).body.id;
    await http.put(`/api/users/${me}/groups`).set(admin).send({ groupIds: [] }).expect(403);
    await http.put(`/api/users/${workerId}/groups`).set(admin)
      .send({ groupIds: ['00000000-0000-4000-8000-000000000000'] }).expect(400);
  });

  it('no repite nombres y exige vaciar el grupo antes de eliminarlo', async () => {
    const group = await create('Temporal', []);
    await http.post('/api/groups').set(admin).send({ name: `temporal ${run}`, permissions: [] }).expect(409);
    await http.post('/api/groups').set(admin).send({ name: `Falso ${run}`, permissions: ['no:existe'] }).expect(400);
    await http.put(`/api/groups/${group.id}/members`).set(admin).send({ add: [workerId] }).expect(200);
    await http.delete(`/api/groups/${group.id}`).set(admin).expect(409);
    await http.put(`/api/groups/${group.id}/members`).set(admin).send({ remove: [workerId] }).expect(200);
    await http.delete(`/api/groups/${group.id}`).set(admin).expect(204);
  });
});
