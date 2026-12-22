import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { DataSource } from 'typeorm';
import { AppModule } from '../src/app.module';
import { configureApp } from '../src/app.setup';
import { useDefaultRules } from './demo-rules';

/** Bandeja de notificaciones: alta por el flujo real y marcado de lectura. Lo creado se elimina al terminar. */
const run = Date.now().toString(36).toUpperCase();

interface FeedItem {
  id: string;
  title: string;
  description: string;
  occurredAt: string;
  tone: string;
  read: boolean;
  route: string;
}

describe('Notificaciones (e2e)', () => {
  let app: INestApplication;
  let http: ReturnType<typeof request>;
  let db: DataSource;
  let restoreRules: () => Promise<unknown>;
  let admin: string;
  let employee: string;
  let employeeId: string;
  let projectId: string;
  let assignmentId: string;
  /** Ids vistos en la bandeja durante el ensayo, para limpiar al terminar. */
  const seen: string[] = [];

  const as = (token: string) => ({ Authorization: `Bearer ${token}` });
  const login = async (email: string) =>
    (await http.post('/api/auth/login').send({ email, password: 'Dev12345!' }).expect(200)).body.accessToken as string;
  const inbox = async (token: string) =>
    (await http.get('/api/notifications').set(as(token)).expect(200)).body as FeedItem[];

  /** El aviso sale sin esperar (fire-and-forget): se da un margen a la bandeja. */
  const waitFor = async (token: string, match: (n: FeedItem) => boolean): Promise<FeedItem> => {
    for (let attempt = 0; attempt < 30; attempt += 1) {
      const found = (await inbox(token)).find(match);
      if (found) return found;
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    throw new Error('La notificación nunca llegó a la bandeja');
  };

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = moduleRef.createNestApplication();
    configureApp(app);
    await app.init();
    http = request(app.getHttpServer());
    db = app.get(DataSource);
    restoreRules = await useDefaultRules(db);
    admin = await login('admin@demo.local');
    employee = await login('employee@demo.local');
    [{ id: employeeId }] = await db.query(`SELECT id FROM users WHERE email = 'employee@demo.local'`);
    projectId = (
      await http
        .post('/api/projects')
        .set(as(admin))
        .send({
          code: `E2E-NT-${run}`,
          name: 'Obra',
          client: 'C',
          owner: 'O',
          startDate: '2026-10-01',
          endDate: '2026-11-01',
        })
        .expect(201)
    ).body.id;
    await http
      .put(`/api/projects/${projectId}/location`)
      .set(as(admin))
      .send({ latitude: 4.6, longitude: -74.08, radiusMeters: 150 })
      .expect(200);
  });

  afterAll(async () => {
    if (seen.length) await db.query(`DELETE FROM notifications WHERE id = ANY($1::uuid[])`, [seen]);
    await db.query(`DELETE FROM assignments WHERE project_id = $1`, [projectId]);
    await db.query(`DELETE FROM projects WHERE id = $1`, [projectId]);
    await restoreRules();
    await app.close();
  });

  it('exige sesión para ver la bandeja', async () => {
    await http.get('/api/notifications').expect(401);
    await http.post('/api/notifications/read-all').expect(401);
    await http.get('/api/notifications/counter').expect(401);
  });

  it('crear una asignación deja el aviso en la bandeja del asignado', async () => {
    const created = await http
      .post('/api/assignments')
      .set(as(admin))
      .send({
        projectId,
        assigneeId: employeeId,
        title: 'Revisar fachada',
        priority: 'Alta',
        dueDate: '2030-01-01',
        tasks: ['Limpiar'],
      })
      .expect(201);
    assignmentId = created.body.id;

    const item = await waitFor(employee, (n) => n.route === `/app/assignments/${assignmentId}`);
    seen.push(item.id);
    expect(item).toMatchObject({
      title: expect.stringContaining('Nueva asignación'),
      description: expect.stringContaining('Revisar fachada'),
      tone: 'info',
      read: false,
    });
    expect(Number.isNaN(Date.parse(item.occurredAt))).toBe(false);
  });

  it('cada quien ve solo lo suyo y no puede tocar lo ajeno', async () => {
    const foreign = await inbox(admin);
    expect(foreign.some((n) => seen.includes(n.id))).toBe(false);

    await http.post(`/api/notifications/${seen[0]}/read`).set(as(admin)).expect(404);
    await http.post('/api/notifications/no-es-uuid/read').set(as(employee)).expect(400);
    await http.get('/api/notifications/no-es-uuid').set(as(employee)).expect(404);
  });

  it('el contador cuenta toda la bandeja y sigue a la lectura', async () => {
    const counter = async (token: string) =>
      (await http.get('/api/notifications/counter').set(as(token)).expect(200)).body as {
        total: number;
        unread: number;
        read: number;
        byTone: Record<'info' | 'success' | 'warning' | 'danger', number>;
      };
    const [{ total, unread }] = await db.query(
      `SELECT count(*)::int AS total, count(*) FILTER (WHERE read_at IS NULL)::int AS unread
         FROM notifications WHERE user_id = $1`,
      [employeeId],
    );

    const before = await counter(employee);
    expect(before).toMatchObject({ total, unread, read: total - unread });
    const { info, success, warning, danger } = before.byTone;
    expect(info + success + warning + danger).toBe(total);
    expect(before.unread).toBeGreaterThan(0);

    await http.post(`/api/notifications/${seen[0]}/read`).set(as(employee)).expect(204);
    const after = await counter(employee);
    expect(after.total).toBe(before.total);
    expect(after.unread).toBe(before.unread - 1);
    expect(after.read).toBe(before.read + 1);
  });

  it('marca una, repite sin efecto y cierra todas', async () => {
    await http.post(`/api/notifications/${seen[0]}/read`).set(as(employee)).expect(204);
    await http.post(`/api/notifications/${seen[0]}/read`).set(as(employee)).expect(204);
    expect((await inbox(employee)).find((n) => n.id === seen[0])?.read).toBe(true);

    await http.post('/api/notifications/read-all').set(as(employee)).expect(204);
    const list = await inbox(employee);
    expect(list.length).toBeGreaterThan(0);
    expect(list.every((n) => n.read)).toBe(true);
  });
});
