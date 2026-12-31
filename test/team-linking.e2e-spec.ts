import { createHash, randomBytes } from 'node:crypto';

import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { DataSource } from 'typeorm';

import { AppModule } from '../src/app.module';
import { configureApp } from '../src/app.setup';
import { joinDemo } from './demo-groups';

/** Quien estaba en el equipo solo como nombre y acepta la invitación. Lo creado se elimina al terminar. */
const run = Date.now().toString(36);
const DOMAIN = `@enlace-${run}.local`;

describe('Unir la cuenta con el nombre del equipo (e2e)', () => {
  let app: INestApplication;
  let http: ReturnType<typeof request>;
  let db: DataSource;
  let admin: Record<string, string>;
  let calls = 0;

  interface Work {
    team: { id: string; userId: string | null; name: string; role: string; taskCount: number }[];
    tasks: { memberId: string | null }[];
  }

  const project = async (names: string[]) => {
    const code = `E2E-EN-${run}-${++calls}`;
    const body = { code, name: code, client: 'C', owner: 'O', startDate: '2026-10-01', endDate: '2027-11-01' };
    const id = (await http.post('/api/projects').set(admin).send(body).expect(201)).body.id as string;
    // Directo en la base: dos personas con el mismo nombre no se pueden escribir desde la pantalla.
    for (const name of names) {
      const [{ id: memberId }] = await db.query(
        `INSERT INTO project_team (tenant_id, project_id, name, role)
         SELECT tenant_id, id, $2, 'Residente' FROM projects WHERE id = $1 RETURNING id`,
        [id, name],
      );
      await http.post(`/api/projects/${id}/tasks`).set(admin)
        .send({ tasks: [{ name: 'Revisar losa', memberId, dueDate: '2026-10-10' }] });
    }
    return id;
  };
  const accept = async (projectId: string, firstName: string, lastName: string): Promise<Work> => {
    const email = `p${++calls}${DOMAIN}`;
    await http.post(`/api/projects/${projectId}/team/invitations`).set(admin).send({ email, role: 'Topógrafo' }).expect(201);
    const token = randomBytes(32).toString('base64url');
    await db.query(`UPDATE invitations SET token_hash = $2 WHERE email = $1`, [
      email, createHash('sha256').update(token).digest('hex'),
    ]);
    await http.post('/api/auth/invitations/accept').set('X-Forwarded-For', `10.9.0.${calls}`)
      .send({ token, password: 'Clave-Segura-2027!', firstName, lastName }).expect(200);
    return (await http.get(`/api/projects/${projectId}/work`).set(admin).expect(200)).body;
  };

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = moduleRef.createNestApplication();
    configureApp(app);
    await app.init();
    http = request(app.getHttpServer());
    db = app.get(DataSource);
    const { body } = await http.post('/api/auth/login').send({ email: 'admin@demo.local', password: 'Dev12345!' }).expect(200);
    admin = { Authorization: `Bearer ${body.accessToken}` };
  });

  afterAll(async () => {
    await db.query(`DELETE FROM projects WHERE code LIKE $1`, [`E2E-EN-${run}-%`]);
    await db.query(`DELETE FROM invitations WHERE email LIKE $1`, [`%${DOMAIN}`]);
    await db.query(`DELETE FROM tenant_users WHERE user_id IN (SELECT id FROM users WHERE email LIKE $1)`, [`%${DOMAIN}`]);
    await db.query(`DELETE FROM audit_log WHERE actor_id IN (SELECT id FROM users WHERE email LIKE $1)`, [`%${DOMAIN}`]);
    await db.query(`DELETE FROM users WHERE email LIKE $1`, [`%${DOMAIN}`]);
    await app.close();
  });

  it('conserva el puesto y las actividades, sin salir dos veces', async () => {
    const id = await project([`Jénnifer  Clavijo${run}`, `Otra Persona${run}`]);
    const work = await accept(id, 'jennifer', `Clavijo${run}`);
    expect(work.team).toHaveLength(2);
    const jennifer = work.team.find((m) => m.userId)!;
    expect(jennifer).toMatchObject({ name: `jennifer Clavijo${run}`, role: 'Topógrafo', taskCount: 1 });
    expect(work.tasks.filter((t) => t.memberId === jennifer.id)).toHaveLength(1);
    expect(work.team.find((m) => !m.userId)?.name).toBe(`Otra Persona${run}`);
  });

  it('no une si hay dos personas con ese nombre en el equipo', async () => {
    const id = await project([`Ana Ruiz${run}`, `ana ruiz${run}`]);
    const work = await accept(id, 'Ana', `Ruiz${run}`);
    expect(work.team).toHaveLength(3);
    expect(work.team.find((m) => m.userId)?.taskCount).toBe(0);
  });

  it('no une si otra cuenta de la empresa se llama igual, ni con un nombre parecido', async () => {
    const [{ id: namesake }] = await db.query(
      `INSERT INTO users (email, password_hash, first_name, last_name) VALUES ($1, 'x', 'Luis', $2) RETURNING id`,
      [`homonimo${DOMAIN}`, `Peña${run}`],
    );
    await joinDemo(db, namesake, 'Colaboradores');
    const id = await project([`Luis Peña${run}`, `Marta Gil${run}`]);
    expect((await accept(id, 'Luis', `Peña${run}`)).team).toHaveLength(3);
    const work = await accept(id, 'Marta Lucía', `Gil${run}`);
    expect(work.team).toHaveLength(4);
    expect(work.team.filter((m) => m.userId).every((m) => m.taskCount === 0)).toBe(true);
  });
});
