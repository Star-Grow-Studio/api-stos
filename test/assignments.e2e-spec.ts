import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { randomUUID } from 'node:crypto';
import { rm } from 'node:fs/promises';
import { join } from 'node:path';
import request from 'supertest';
import { DataSource } from 'typeorm';
import { AppModule } from '../src/app.module';
import { configureApp } from '../src/app.setup';
import { forgetNotifications, useDefaultRules } from './demo-rules';
import { RecurrentTasksService } from '../src/modules/assignments/recurrent-tasks.service';
import { NonComplianceService } from '../src/modules/assignments/non-compliance.service';

/** Flujo completo de una asignación. Lo creado lleva el prefijo E2E-AS- y se elimina al terminar. */
const run = Date.now().toString(36).toUpperCase();
const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.from('prueba')]);

describe('Asignaciones (e2e)', () => {
  let app: INestApplication;
  let http: ReturnType<typeof request>;
  let db: DataSource;
  let restoreRules: () => Promise<unknown>;
  let admin: string;
  let employee: string;
  let employeeId: string;
  /** Segundo colaborador del tenant, para poder reasignar (solo hay uno en el seed). */
  let otherEmployeeId: string;
  const otherEmail = `standby-${run.toLowerCase()}@e2e.local`;
  let projectId: string;
  let assignment: { id: string; tasks: { id: string }[] };

  const as = (token: string) => ({ Authorization: `Bearer ${token}` });
  const login = async (email: string) =>
    (await http.post('/api/auth/login').send({ email, password: 'Dev12345!' }).expect(200)).body.accessToken as string;
  const body = () => ({
    projectId,
    assigneeId: employeeId,
    title: 'Revisar fachada',
    priority: 'Alta',
    dueDate: '2030-01-01',
    tasks: ['Limpiar', 'Pintar'],
  });
  const upload = (latitude: number, token = employee) =>
    http
      .post(`/api/assignments/${assignment.id}/evidences`)
      .set(as(token))
      .field('latitude', String(latitude))
      .field('longitude', '-74.08')
      .field('accuracy', '10')
      .attach('file', PNG, 'foto.png');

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
    const argon2 = await import('argon2');
    const [{ id: otherId }] = await db.query(
      `INSERT INTO users (email, password_hash, first_name, last_name) VALUES ($1, $2, 'Segundo', 'E2E') RETURNING id`,
      [otherEmail, await argon2.hash('Dev12345!')],
    );
    await db.query(
      `INSERT INTO tenant_users (tenant_id, user_id, role_id)
       SELECT t.id, $1, r.id FROM tenants t, roles r WHERE t.slug = 'demo' AND r.code = 'employee'`,
      [otherId],
    );
    otherEmployeeId = otherId;
    projectId = (
      await http
        .post('/api/projects')
        .set(as(admin))
        .send({ code: `E2E-AS-${run}`, name: 'Obra', client: 'C', owner: 'O', startDate: '2026-10-01', endDate: '2026-11-01' })
        .expect(201)
    ).body.id;
  });

  afterAll(async () => {
    await forgetNotifications(db, projectId);
    const dir = process.env.FILES_LOCAL_DIR ?? 'storage';
    const where = `entity_id IN (SELECT id FROM assignments WHERE project_id = $1)`;
    const stored = await db.query(`SELECT storage_key FROM files WHERE ${where}`, [projectId]);
    await db.query(`DELETE FROM files WHERE ${where}`, [projectId]);
    await Promise.all(stored.map((r: { storage_key: string }) => rm(join(dir, r.storage_key), { force: true })));
    await db.query(`DELETE FROM projects WHERE id = $1`, [projectId]);
    await db.query(`DELETE FROM tenant_users WHERE user_id IN (SELECT id FROM users WHERE email = $1)`, [otherEmail]);
    await db.query(`DELETE FROM users WHERE email = $1`, [otherEmail]);
    await restoreRules();
    await app.close();
  });

  it('exige ubicación en el proyecto y permiso para crear', async () => {
    await http.post('/api/assignments').set(as(employee)).send(body()).expect(403);
    await http.post('/api/assignments').set(as(admin)).send(body()).expect(400);
    await http
      .put(`/api/projects/${projectId}/location`)
      .set(as(admin))
      .send({ latitude: 4.6, longitude: -74.08, radiusMeters: 150 })
      .expect(200);
    assignment = (await http.post('/api/assignments').set(as(admin)).send(body()).expect(201)).body;
    expect(assignment).toMatchObject({ status: 'pending', progress: 0, evidencesCount: 0 });
  });

  it('el colaborador la ve, con su proyecto, y solo él la ejecuta', async () => {
    const list = (await http.get('/api/assignments').set(as(employee)).expect(200)).body;
    expect(list.map((a: { id: string }) => a.id)).toContain(assignment.id);
    await http.get(`/api/projects/${projectId}`).set(as(employee)).expect(200);
    await upload(4.6).expect(409);
    await http.post(`/api/assignments/${assignment.id}/start`).set(as(admin)).expect(403);
    await http.post(`/api/assignments/${assignment.id}/start`).set(as(employee)).expect(200);
    await http.post(`/api/assignments/${assignment.id}/start`).set(as(employee)).expect(409);
  });

  it('el paquete sin conexión trae el detalle solo a quien ejecuta', async () => {
    type Pack = { assignments: { id: string }[]; quickComments: string[]; details: Record<string, any>[] };
    const pack = async (who: string) =>
      (await http.get('/api/assignments/offline-pack').set(as(who)).expect(200)).body as Pack;
    const mine = await pack(employee);
    expect(mine.assignments.map((a) => a.id)).toContain(assignment.id);
    const detail = mine.details.find((d) => d.assignment.id === assignment.id)!;
    const url = `/api/assignments/${assignment.id}`;
    // Misma forma que cada endpoint por separado.
    expect(detail.assignment).toEqual((await http.get(url).set(as(employee)).expect(200)).body);
    expect(detail.history).toEqual((await http.get(`${url}/history`).set(as(employee)).expect(200)).body);
    expect(detail).toMatchObject({ evidences: [], requestPhotos: [], feedback: [] });
    expect((await pack(admin)).details.some((d) => d.assignment.id === assignment.id)).toBe(false);
  });

  it('solo acepta fotos dentro del perímetro y máximo 5', async () => {
    const far = await upload(4.61).expect(403);
    expect(far.body.message).toContain('150 m');
    await upload(4.6, admin).expect(403);
    for (let i = 0; i < 5; i += 1) await upload(4.6005).expect(201);
    await upload(4.6).expect(409);
  });

  it('lo hecho sin conexión se aplica una sola vez y con su hora real', async () => {
    const other = (await http.post('/api/assignments').set(as(admin)).send({ ...body(), tasks: ['Revisar'] }).expect(201))
      .body as typeof assignment;
    const url = `/api/assignments/${other.id}`;
    // Creada hace dos días, para que quepa lo que se hizo sin red.
    await db.query(`UPDATE assignments SET created_at = now() - interval '2 days' WHERE id = $1`, [other.id]);
    const HOUR = 3_600_000;
    const op = (hoursAgo: number, id = randomUUID()) => ({
      ...as(employee),
      'X-Operation-Id': id,
      'X-Operation-Age': String(hoursAgo * HOUR),
    });
    const hoursSince = (date: string) => Math.round((Date.now() - Date.parse(date)) / HOUR);

    const start = op(5);
    const started = (await http.post(`${url}/start`).set(start).expect(200)).body;
    expect(hoursSince(started.startedAt)).toBe(5);
    // Repetida, incluso en paralelo, responde bien y no cambia nada.
    const again = await Promise.all([1, 2, 3].map(() => http.post(`${url}/start`).set(start).expect(200)));
    for (const { body: same } of again) expect(same.startedAt).toBe(started.startedAt);
    await http.post(`/api/assignments/${assignment.id}/start`).set(start).expect(409);

    // Nunca antes del inicio.
    const photo = (headers: Record<string, string>) =>
      http
        .post(`${url}/evidences`)
        .set(headers)
        .field('latitude', '4.6')
        .field('longitude', '-74.08')
        .field('accuracy', '10')
        .attach('file', PNG, 'foto.png')
        .expect(201);
    const first = op(4);
    const sameTime = await Promise.all([photo(first), photo(first), photo(first)]);
    expect(new Set(sameTime.map((r) => r.body.id)).size).toBe(1);
    await photo(op(40));
    const photos = (await http.get(`${url}/evidences`).set(as(employee)).expect(200)).body;
    expect(photos.map((p: { metadata: { capturedAt: string } }) => hoursSince(p.metadata.capturedAt))).toEqual([4, 5]);

    const post = op(3);
    const note = { category: 'acceso', comment: 'Portón cerrado' };
    await http.post(`${url}/feedback`).set(post).send(note).expect(201);
    const [saved, ...rest] = (await http.post(`${url}/feedback`).set(post).send(note).expect(201)).body;
    expect(rest).toEqual([]);
    expect(saved.id).toBe(post['X-Operation-Id']);
    expect(hoursSince(saved.createdAt)).toBe(3);

    await http.patch(`${url}/tasks/${other.tasks[0].id}`).set(op(2)).send({ completed: true }).expect(200);
    const close = op(1);
    const complete = () => http.post(`${url}/complete`).set(close).send({ comment: 'Listo' }).expect(200);
    const done = (await complete()).body;
    expect(hoursSince(done.completedAt)).toBe(1);
    expect((await complete()).body.completedAt).toBe(done.completedAt);
    expect((await http.get(`${url}/feedback`).set(as(employee)).expect(200)).body).toHaveLength(2);

    await http.post(`${url}/start`).set({ ...as(employee), 'X-Operation-Id': 'no-es-uuid' }).expect(400);
    await http.post(`${url}/start`).set({ ...as(employee), 'X-Operation-Age': '-5' }).expect(400);
  });

  it('creada sin conexión, se crea una sola vez aunque se repita el envío', async () => {
    const planning = (await http.get('/api/assignments/offline-pack/planning').set(as(admin)).expect(200)).body;
    await http.get('/api/assignments/offline-pack/planning').set(as(employee)).expect(403);
    // Misma forma que lo que consulta el formulario.
    const same = async (path: string) => (await http.get(`/api${path}`).set(as(admin)).expect(200)).body;
    expect(planning.projects).toEqual(await same('/projects?limit=100'));
    expect(planning.assignees).toEqual(await same('/assignments/assignees'));
    const place = planning.places.find((p: { projectId: string }) => p.projectId === projectId);
    expect(place.location).toEqual(await same(`/projects/${projectId}/location`));
    expect(place.areas).toEqual(await same(`/projects/${projectId}/areas`));

    const headers = { ...as(admin), 'X-Operation-Id': randomUUID(), 'X-Operation-Age': String(2 * 3_600_000) };
    const send = () => http.post('/api/assignments').set(headers).send(body()).expect(201);
    const ids = (await Promise.all([send(), send(), send()])).map((r) => r.body.id);
    ids.push((await send()).body.id);
    expect(new Set(ids).size).toBe(1);
    const [{ hours }] = await db.query(
      `SELECT round(extract(epoch FROM received_at - performed_at) / 3600)::int AS hours
         FROM field_operations WHERE assignment_id = $1 AND action = 'assignment.created'`,
      [ids[0]],
    );
    expect(hours).toBe(2);
  });

  it('no se completa con menos de 2 fotos', async () => {
    const other = (await http.post('/api/assignments').set(as(admin)).send({ ...body(), tasks: ['Revisar'] }).expect(201))
      .body as typeof assignment;
    const url = `/api/assignments/${other.id}`;
    const complete = () =>
      http.post(`${url}/complete`).set(as(employee)).send({ comment: 'Trabajo finalizado sin novedades' });
    const photo = () =>
      http
        .post(`${url}/evidences`)
        .set(as(employee))
        .field('latitude', '4.6')
        .field('longitude', '-74.08')
        .field('accuracy', '10')
        .attach('file', PNG, 'foto.png')
        .expect(201);
    await http.post(`${url}/start`).set(as(employee)).expect(200);
    await http.patch(`${url}/tasks/${other.tasks[0].id}`).set(as(employee)).send({ completed: true }).expect(200);
    await complete().expect(409);
    await photo();
    await complete().expect(409);
    await photo();
    await complete().expect(200);
  });

  it('marca lo vencido una sola vez y reabrir conserva todo', async () => {
    const created = (await http.post('/api/assignments').set(as(admin)).send(body()).expect(201)).body;
    const url = `/api/assignments/${created.id}`;
    const reopen = (dueDate: string, token = admin) =>
      http.post(`${url}/reopen`).set(as(token)).send({ reason: 'Prórroga', dueDate });
    await reopen('2030-02-01').expect(409);

    await db.query(`UPDATE assignments SET due_date = '2020-01-01' WHERE id = $1`, [created.id]);
    const job = app.get(NonComplianceService);
    await job.flagOverdue();
    await job.flagOverdue();
    const history = () => http.get(`${url}/history`).set(as(employee)).expect(200);
    expect((await history()).body.nonCompliances).toMatchObject([{ type: 'plazo', reportedByName: null }]);

    const manual = { title: 'Mal acabado', description: 'Pintura levantada', type: 'calidad', severity: 'media' };
    await http.post(`${url}/non-compliances`).set(as(employee)).send(manual).expect(403);
    await http.post(`${url}/non-compliances`).set(as(admin)).send(manual).expect(201);
    await http.post(`${url}/non-compliances`).set(as(admin)).send({ ...manual, dueDate: '2020-01-05' }).expect(201);
    expect(await job.remindCorrectiveOverdue()).toBeGreaterThanOrEqual(1);
    expect(await job.remindCorrectiveOverdue()).toBe(0);

    await reopen('2030-02-01', employee).expect(403);
    await reopen('2020-02-01').expect(400);
    const reopened = (await reopen('2030-02-01').expect(200)).body;
    expect(reopened).toMatchObject({ status: 'in_progress', dueDate: '2030-02-01', hasNonCompliance: false });
    expect(reopened.tasks).toHaveLength(2);
    const after = (await history()).body;
    expect(after.nonCompliances).toHaveLength(3);
    expect(after.reopenings).toMatchObject([{ reason: 'Prórroga' }]);
  });

  it('una asignación no cumplida queda en espera hasta reanudarla', async () => {
    const created = (
      await http.post('/api/assignments').set(as(admin)).send({ ...body(), tasks: ['Revisar'] }).expect(201)
    ).body as typeof assignment & { assigneeId: string; dueDate: string; priority: string };
    const url = `/api/assignments/${created.id}`;
    await http.post(`${url}/start`).set(as(employee)).expect(200);

    // Marcarla como no cumplida la pausa en la misma transacción que el registro.
    const nc = { title: 'Mal acabado', description: 'Pintura levantada', type: 'calidad', severity: 'media' };
    await http.post(`${url}/non-compliances`).set(as(admin)).send(nc).expect(201);
    expect((await http.get(url).set(as(admin)).expect(200)).body).toMatchObject({ status: 'stand_by' });

    // En espera no se finaliza ni se vuelve a tomar.
    await http.post(`${url}/complete`).set(as(employee)).send({ comment: 'Cierre apresurado' }).expect(409);
    await http.post(`${url}/start`).set(as(employee)).expect(409);

    // Reanudar vuelve al ciclo, cierra los incumplimientos y no admite repetirlo.
    await http.post(`${url}/resume`).set(as(employee)).expect(403);
    const resumed = (await http.post(`${url}/resume`).set(as(admin)).expect(200)).body;
    expect(resumed).toMatchObject({ status: 'in_progress', hasNonCompliance: false });
    await http.post(`${url}/resume`).set(as(admin)).expect(409);

    // Segunda vuelta: reasignar está permitido, pero no saca de la espera.
    await http.post(`${url}/non-compliances`).set(as(admin)).send(nc).expect(201);
    const changes = { title: created.title, priority: created.priority, dueDate: created.dueDate };
    const reassign = (assigneeId: string) => http.put(url).set(as(admin)).send({ ...changes, assigneeId });
    expect((await reassign(otherEmployeeId).expect(200)).body).toMatchObject({ status: 'stand_by' });
    expect((await reassign(employeeId).expect(200)).body).toMatchObject({ status: 'stand_by' });

    // Reasignada, la reanudación la deja pendiente de que la tomen.
    const retaken = (await http.post(`${url}/resume`).set(as(admin)).expect(200)).body;
    expect(retaken).toMatchObject({ status: 'pending', hasNonCompliance: false });

    // Con la asignación activa otra vez, el cierre exige tareas, evidencias y observación.
    await http.post(`${url}/start`).set(as(employee)).expect(200);
    await http.patch(`${url}/tasks/${created.tasks[0].id}`).set(as(employee)).send({ completed: true }).expect(200);
    const photo = () =>
      http
        .post(`${url}/evidences`)
        .set(as(employee))
        .field('latitude', '4.6')
        .field('longitude', '-74.08')
        .field('accuracy', '10')
        .attach('file', PNG, 'foto.png');
    await photo().expect(201);
    await photo().expect(201);
    await http
      .post(`${url}/complete`)
      .set(as(employee))
      .send({ comment: 'Trabajo retomado y finalizado' })
      .expect(200);
    const history = (await http.get(`${url}/history`).set(as(admin)).expect(200)).body;
    expect(history.changes.map((c: { action: string }) => c.action)).toEqual(
      expect.arrayContaining(['assignment.stand_by', 'assignment.resumed']),
    );
  });

  it('edita, cambia tareas y cancela solo mientras está abierta', async () => {
    const created = (await http.post('/api/assignments').set(as(admin)).send(body()).expect(201)).body;
    const url = `/api/assignments/${created.id}`;
    const changes = {
      assigneeId: created.assigneeId,
      title: 'Título corregido',
      priority: 'Baja',
      dueDate: created.dueDate,
      estimatedMinutes: 60,
    };
    await http.put(url).set(as(employee)).send(changes).expect(403);
    await http.put(url).set(as(admin)).send({ ...changes, dueDate: '2020-01-01' }).expect(400);
    const updated = (await http.put(url).set(as(admin)).send(changes).expect(200)).body;
    expect(updated).toMatchObject({ title: 'Título corregido', priority: 'Baja', estimatedMinutes: 60 });

    const added = (await http.post(`${url}/tasks`).set(as(admin)).send({ title: 'Extra' }).expect(201)).body;
    expect(added.tasks).toHaveLength(3);
    for (const task of added.tasks.slice(1)) await http.delete(`${url}/tasks/${task.id}`).set(as(admin)).expect(200);
    await http.delete(`${url}/tasks/${added.tasks[0].id}`).set(as(admin)).expect(409);

    const cancel = (token: string) => http.post(`${url}/cancel`).set(as(token)).send({ reason: 'Ya no aplica' });
    await cancel(employee).expect(403);
    expect((await cancel(admin).expect(200)).body.status).toBe('cancelled');
    await http.put(url).set(as(admin)).send(changes).expect(409);
    await http.post(`${url}/start`).set(as(employee)).expect(409);
    const history = (await http.get(`${url}/history`).set(as(admin)).expect(200)).body;
    expect(history.changes.map((c: { action: string }) => c.action)).toEqual(
      expect.arrayContaining(['assignment.edited', 'assignment.task_added', 'assignment.cancelled']),
    );
  });

  it('programa tareas recurrentes y genera una sola asignación por día', async () => {
    const task = {
      projectId: body().projectId,
      assigneeId: body().assigneeId,
      title: 'Inspección diaria',
      estimatedMinutes: 30,
      frequency: 'daily',
      daysOfWeek: [0, 1, 2, 3, 4, 5, 6],
      isActive: true,
    };
    const url = '/api/recurrent-tasks';
    await http.post(url).set(as(employee)).send(task).expect(403);
    await http.post(url).set(as(admin)).send({ ...task, daysOfWeek: [] }).expect(400);
    const created = (await http.post(url).set(as(admin)).send(task).expect(201)).body;
    expect(created).toMatchObject({ configured: true, todayAssignment: null });

    // Al arrancar crea la que falta; la revisión de cada hora no la repite.
    const job = app.get(RecurrentTasksService);
    await job.onApplicationBootstrap();
    const row = async () =>
      (await http.get(url).set(as(admin)).expect(200)).body.find((t: { id: string }) => t.id === created.id);
    expect((await row()).todayAssignment).not.toBeNull();
    await job.generateDue();
    const generate = () => http.post(`${url}/${created.id}/generate`).set(as(admin)).expect(200);
    const first = (await generate()).body;
    expect((await generate()).body.id).toBe(first.id);
    expect(first).toMatchObject({ title: task.title, status: 'pending', dueDate: first.startDate });
    const rows = await db.query(`SELECT count(*)::int AS n FROM assignments WHERE recurrent_task_id = $1`, [created.id]);
    expect(rows[0].n).toBe(1);

    const copy = (await http.post(`${url}/${created.id}/duplicate`).set(as(admin)).expect(201)).body;
    expect(copy.isActive).toBe(false);
    await http.post(`${url}/${copy.id}/generate`).set(as(admin)).expect(409);
    await http.patch(`${url}/${created.id}`).set(as(admin)).send({ isActive: false }).expect(200);
    for (const id of [created.id, copy.id]) await http.delete(`${url}/${id}`).set(as(admin)).expect(204);
    await http.get(`/api/assignments/${first.id}`).set(as(admin)).expect(200);
  });

  it('registra novedades y respuestas', async () => {
    const url = `/api/assignments/${assignment.id}/feedback`;
    await http.post(url).set(as(employee)).send({ category: 'materiales', comment: 'x' }).expect(400);
    await http.post(url).set(as(employee)).send({ category: 'acceso', comment: '   ' }).expect(400);
    const [post] = (await http.post(url).set(as(employee)).send({ category: 'acceso', comment: 'Puerta cerrada' }).expect(201))
      .body as { id: string }[];
    await http.post(`${url}/${post.id}/replies`).set(as(admin)).send({ comment: 'Ya envío las llaves' }).expect(201);
    const list = (await http.get(url).set(as(admin)).expect(200)).body;
    expect(list).toMatchObject([
      { category: 'acceso', comment: 'Puerta cerrada', replies: [{ comment: 'Ya envío las llaves' }] },
    ]);
  });

  it('avanza por tareas y se completa al terminarlas', async () => {
    const [first, second] = assignment.tasks;
    const task = (id: string) =>
      http.patch(`/api/assignments/${assignment.id}/tasks/${id}`).set(as(employee)).send({ completed: true });
    expect((await task(first.id).expect(200)).body.progress).toBe(50);
    // Sin constancia en observaciones el cierre no pasa validación.
    await http.post(`/api/assignments/${assignment.id}/complete`).set(as(employee)).expect(400);
    await http.post(`/api/assignments/${assignment.id}/complete`).set(as(employee)).send({ comment: '   ' }).expect(400);
    await http.post(`/api/assignments/${assignment.id}/complete`).set(as(employee)).send({ comment: 'Fachada revisada' }).expect(409);
    await task(second.id).expect(200);
    const done = await http
      .post(`/api/assignments/${assignment.id}/complete`)
      .set(as(employee))
      .send({ comment: 'Fachada revisada' })
      .expect(200);
    expect(done.body).toMatchObject({ status: 'completed', progress: 100, evidencesCount: 5 });

    // La constancia queda publicada en Novedades y observaciones.
    const feedback = (
      await http.get(`/api/assignments/${assignment.id}/feedback`).set(as(admin)).expect(200)
    ).body as { category: string; comment: string }[];
    expect(feedback).toContainEqual(
      expect.objectContaining({ category: 'finalizacion', comment: 'Fachada revisada' }),
    );
  });
});
