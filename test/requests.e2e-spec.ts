import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { DataSource } from 'typeorm';
import { AppModule } from '../src/app.module';
import { configureApp } from '../src/app.setup';
import { forgetNotifications, useDefaultRules } from './demo-rules';
import { MailService } from '../src/modules/mail/mail.service';

const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==',
  'base64',
);

describe('Solicitudes (e2e)', () => {
  let app: INestApplication;
  let db: DataSource;
  let restoreRules: () => Promise<unknown>;
  let http: ReturnType<typeof request>;
  let admin: string;
  let employee: string;
  let employeeId: string;
  let projectId: string;
  let sentCode = '';
  const run = Date.now().toString(36).toUpperCase();
  const as = (token: string) => ({ Authorization: `Bearer ${token}` });
  const login = async (email: string) =>
    (await http.post('/api/auth/login').send({ email, password: 'Dev12345!' }))
      .body.accessToken as string;

  beforeAll(async () => {
    const module = await Test.createTestingModule({ imports: [AppModule] })
      .overrideProvider(MailService)
      .useValue({ sendRequestLookupCode: async (_to: string, _p: string, code: string) => void (sentCode = code) })
      .compile();
    app = module.createNestApplication();
    configureApp(app);
    await app.listen(0, '127.0.0.1');
    db = app.get(DataSource);
    restoreRules = await useDefaultRules(db);
    http = request(app.getHttpServer());
    admin = await login('admin@demo.local');
    employee = await login('employee@demo.local');
    [{ id: employeeId }] = await db.query(`SELECT id FROM users WHERE email = 'employee@demo.local'`);
    projectId = (
      await http.post('/api/projects').set(as(admin))
        .send({ code: `E2E-RQ-${run}`, name: 'Torre Ñandú', client: 'C', owner: 'O', startDate: '2026-10-01', endDate: '2026-11-01' })
        .expect(201)
    ).body.id;
    await http.put(`/api/projects/${projectId}/location`).set(as(admin))
      .send({ latitude: 10.99, longitude: -74.8, radiusMeters: 150 }).expect(200);
  });

  afterAll(async () => {
    await forgetNotifications(db, projectId);
    await db.query(
      `DELETE FROM files WHERE entity_type = 'request' AND entity_id IN (SELECT id FROM requests WHERE project_id = $1)`,
      [projectId],
    );
    await db.query(`DELETE FROM requests WHERE project_id = $1`, [projectId]);
    await db.query(
      `DELETE FROM files WHERE entity_type = 'assignment' AND entity_id IN (SELECT id FROM assignments WHERE project_id = $1)`,
      [projectId],
    );
    await db.query(`DELETE FROM assignments WHERE project_id = $1`, [projectId]);
    await db.query(`DELETE FROM projects WHERE id = $1`, [projectId]);
    await restoreRules();
    await app.close();
  });

  /** Abre un stream real y devuelve cómo leer lo que va llegando. */
  async function listen(path: string, token?: string) {
    const abort = new AbortController();
    const response = await fetch(`${await app.getUrl()}${path}`, {
      signal: abort.signal,
      headers: token ? as(token) : {},
    });
    expect(response.status).toBe(200);
    const reader = response.body!.getReader();
    let text = '';
    void (async () => {
      const decoder = new TextDecoder();
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        text += decoder.decode(value);
      }
    })().catch(() => undefined);
    return {
      updates: async () => {
        await new Promise((resolve) => setTimeout(resolve, 250));
        return text.split('"updated"').length - 1;
      },
      close: () => abort.abort(),
    };
  }

  it('publica el portal solo al habilitarlo y atiende una solicitud de principio a fin', async () => {
    const portals = (await http.get('/api/requests/portals').set(as(admin)).expect(200)).body;
    const portal = portals.find((p: { projectId: string }) => p.projectId === projectId);
    expect(portal).toMatchObject({ isEnabled: false });
    expect(portal.slug).toMatch(/^torre-nandu-[0-9a-f]{8}$/);
    const url = `/api/public/portals/${portal.slug}`;
    await http.get(url).expect(404);
    await http.put(`/api/requests/portals/${projectId}`).set(as(employee)).send({ isEnabled: true }).expect(403);
    await http.put(`/api/requests/portals/${projectId}`).set(as(admin)).send({ isEnabled: true }).expect(200);
    expect((await http.get(url).expect(200)).body).not.toHaveProperty('tenantId');

    const send = () =>
      http.post(`${url}/requests`).field('requesterName', 'Mariana').field('requesterEmail', 'Mariana@Correo.co')
        .field('spaceLocation', 'Local 104').field('category', 'maintenance').field('description', 'Fuga de agua');
    await send().attach('files', Buffer.from('no soy imagen'), 'x.png').expect(400);
    const created = (await send().attach('files', PNG, 'fuga.png').expect(201)).body;
    expect(created.radicado).toMatch(/^NOV-.+-[2-9A-Z]{6}$/);

    await http.get('/api/requests').expect(401);
    const [item] = (await http.get('/api/requests').set(as(admin)).expect(200)).body.filter(
      (r: { projectId: string }) => r.projectId === projectId,
    );
    const one = `/api/requests/${item.id}`;
    const inbox = await listen('/api/requests/stream', admin);
    const others = await listen('/api/requests/stream', employee);
    const visitor = await listen(`/api/public/tracking/${created.radicado}/stream`);
    await http.get('/api/public/tracking/NADA/stream').expect(404);
    const say = (type: string, content: string) =>
      http.post(`${one}/activities`).set(as(admin)).send({ type, content }).expect(201);
    await say('internal_note', 'Secreto interno');
    // En vivo: el equipo se entera; ni el solicitante ni quien no la tiene asignada.
    expect(await inbox.updates()).toBe(1);
    expect(await visitor.updates()).toBe(0);
    expect(await others.updates()).toBe(0);
    await say('public_response', 'Vamos mañana');
    expect(await visitor.updates()).toBe(1);
    await http.get(one).set(as(employee)).expect(404);
    await http.patch(`${one}/status`).set(as(admin)).send({ status: 'REJECTED' }).expect(400);
    await http.patch(`${one}/status`).set(as(admin)).send({ status: 'IN_REVIEW', note: 'Ojo con este cliente' }).expect(200);

    const convert = { assigneeId: employeeId, title: 'Reparar fuga', dueDate: '2030-01-01' };
    const converted = (await http.post(`${one}/convert`).set(as(admin)).send(convert).expect(201)).body;
    expect(converted).toMatchObject({ status: 'ASSIGNED', assignedEmployeeId: employeeId });
    expect(converted.associatedAssignmentCode).toMatch(/^A-/);
    expect(converted.attachments).toHaveLength(1);
    // Las fotos acompañan a la asignación: las ve quien la ejecuta.
    const photos = `/api/assignments/${converted.associatedAssignmentId}/request-photos`;
    expect((await http.get(photos).set(as(employee)).expect(200)).body).toHaveLength(1);
    await http.post(`${one}/convert`).set(as(admin)).send(convert).expect(409);
    expect(await others.updates()).toBe(1);

    // Completar la asignación resuelve la novedad; reabrirla la devuelve a en progreso.
    const assignment = `/api/assignments/${converted.associatedAssignmentId}`;
    await http.post(`${assignment}/start`).set(as(employee)).expect(200);
    const { tasks } = (await http.get(assignment).set(as(employee)).expect(200)).body;
    for (const task of tasks) {
      await http.patch(`${assignment}/tasks/${task.id}`).set(as(employee)).send({ completed: true }).expect(200);
    }
    for (let i = 0; i < 2; i++) {
      await http.post(`${assignment}/evidences`).set(as(employee))
        .field('latitude', '10.99').field('longitude', '-74.8').field('accuracy', '5')
        .attach('file', PNG, 'e.png').expect(201);
    }
    // El solicitante ve el avance en cifras, sin nombres de tareas ni de quien las hace.
    const link = `/api/public/tracking/${created.trackingToken}`;
    const live = (await http.get(link).expect(200)).body;
    expect(live).toMatchObject({ tenantSlug: 'demo', canObserve: true });
    expect(live.progress).toMatchObject({ status: 'in_progress', percent: 95, totalTasks: tasks.length });

    // Observa con el enlace privado; con el radicado solo puede consultar.
    const byCode = `/api/public/tracking/${created.radicado}`;
    expect((await http.get(byCode).expect(200)).body.canObserve).toBe(false);
    await http.post(`${byCode}/observations`).field('content', 'Hola').expect(404);
    await http.post(`${link}/observations`).field('content', '  ').expect(400);
    await http.post(`${link}/observations`).field('content', 'x').attach('files', Buffer.from('no'), 'x.png').expect(400);
    const seen = [await inbox.updates(), await others.updates(), await visitor.updates()];
    await http.post(`${link}/observations`).field('content', 'Sigue goteando').attach('files', PNG, 'goteo.png').expect(201);
    expect([await inbox.updates(), await others.updates(), await visitor.updates()]).toEqual(seen.map((n) => n + 1));
    // La ven el administrador y el colaborador, en la novedad y en la asignación.
    for (const token of [admin, employee]) {
      const { activities } = (await http.get(one).set(as(token)).expect(200)).body;
      expect(activities[0]).toMatchObject({ type: 'client_observation', content: 'Sigue goteando', authorName: 'Mariana' });
      expect(activities[0].attachments).toHaveLength(1);
      const [observation] = (await http.get(`${assignment}/feedback`).set(as(token)).expect(200)).body;
      expect(observation).toMatchObject({
        category: 'cliente', comment: 'Sigue goteando', authorName: 'Mariana', authorContact: 'mariana@correo.co',
      });
      expect(observation.photos).toHaveLength(1);
    }
    // El colaborador y el administrador le responden desde la asignación y el solicitante lo ve en vivo.
    const [observation] = (await http.get(`${assignment}/feedback`).set(as(admin)).expect(200)).body;
    const answer = (parent: string, token: string, comment: string) =>
      http.post(`${assignment}/feedback/${parent}/replies`).set(as(token)).send({ comment });
    const waiting = await visitor.updates();
    await answer(observation.id, employee, 'Voy en camino').expect(201);
    expect(await visitor.updates()).toBe(waiting + 1);
    const [answered] = (await answer(observation.id, admin, 'Confirmado').expect(201)).body;
    expect(answered.replies.map((r: { comment: string }) => r.comment)).toEqual(['Voy en camino', 'Confirmado']);
    await answer(projectId, admin, 'A nadie').expect(404);
    // Lo que el equipo se escribe entre sí no sale al portal.
    const team = (await http.post(`${assignment}/feedback`).set(as(admin))
      .send({ category: 'comentario', comment: 'Charla interna' }).expect(201)).body;
    expect(team[0]).toMatchObject({ category: 'comentario', comment: 'Charla interna' });
    await answer(team[0].id, employee, 'Réplica interna').expect(201);
    const seenByClient = (await http.get(link).expect(200)).body.publicActivities;
    expect(seenByClient.filter((a: { replyTo: string | null }) => a.replyTo === observation.id)).toHaveLength(2);
    expect(JSON.stringify(seenByClient)).not.toMatch(/Charla interna|Réplica interna/);

    const before = await visitor.updates();
    await http.post(`${assignment}/complete`).set(as(employee)).send({ comment: 'Novedad resuelta al completar' }).expect(200);
    expect(await visitor.updates()).toBe(before + 1);
    expect((await http.get(one).set(as(admin)).expect(200)).body.status).toBe('RESOLVED');
    await http.post(`${assignment}/reopen`).set(as(admin))
      .send({ reason: 'Sigue la fuga', dueDate: '2030-02-01' }).expect(200);
    expect((await http.get(one).set(as(admin)).expect(200)).body.status).toBe('IN_PROGRESS');
    for (const stream of [inbox, others, visitor]) stream.close();
    const mine = (await http.get(one).set(as(employee)).expect(200)).body;
    expect(JSON.stringify(mine)).not.toContain('Secreto interno');

    // El seguimiento público no muestra nada interno.
    const tracking = (await http.get(`/api/public/tracking/${created.radicado.toLowerCase()}`).expect(200)).body;
    const visible = JSON.stringify(tracking);
    expect(visible).toContain('Vamos mañana');
    expect(visible).not.toMatch(/Secreto interno|Ojo con este cliente|Reparar fuga|mariana@correo/i);
    await http.get(`/api/public/tracking/${created.trackingToken}`).expect(200);

    // Consulta por correo: la respuesta no revela si existe.
    const ask = (email: string) => http.post(`${url}/lookup-code`).send({ email }).expect(200);
    expect((await ask('nadie@correo.co')).body).toEqual((await ask('mariana@correo.co')).body);
    const verify = (code: string) => http.post(`${url}/lookup`).send({ email: 'mariana@correo.co', code });
    await verify(sentCode === '000000' ? '111111' : '000000').expect(400);
    expect((await verify(sentCode).expect(200)).body).toHaveLength(1);
    await verify(sentCode).expect(400);
  });
});
