import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { DataSource } from 'typeorm';
import { AppModule } from '../src/app.module';
import { configureApp } from '../src/app.setup';

/**
 * CRUD de proyectos de extremo a extremo contra la base de desarrollo (requiere `npm run seed`).
 * Todo lo que crea lleva el prefijo E2E- y se elimina al terminar.
 */
const PREFIX = 'E2E';
const run = Date.now().toString(36).toUpperCase();
const code = (n: number) => `${PREFIX}-${run}-${n}`;

describe('Projects (e2e)', () => {
  let app: INestApplication;
  let http: ReturnType<typeof request>;
  let dataSource: DataSource;
  let admin: string;
  let employee: string;
  let projectId: string;

  const login = async (email: string) => {
    const res = await http.post('/api/auth/login').send({ email, password: 'Dev12345!' }).expect(200);
    return res.body.accessToken as string;
  };
  const as = (token: string) => ({ Authorization: `Bearer ${token}` });

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = moduleRef.createNestApplication();
    configureApp(app);
    await app.init();
    http = request(app.getHttpServer());
    dataSource = app.get(DataSource);
    admin = await login('admin@demo.local');
    employee = await login('employee@demo.local');
  });

  afterAll(async () => {
    await dataSource.query(`DELETE FROM projects WHERE code LIKE $1`, [`${PREFIX}-${run}-%`]);
    await app.close();
  });

  const payload = (n: number, extra: Record<string, unknown> = {}) => ({
    code: code(n),
    name: `Proyecto e2e ${n}`,
    client: 'Cliente E2E',
    owner: 'Responsable E2E',
    startDate: '2026-10-02',
    endDate: '2026-11-30',
    ...extra,
  });

  describe('autenticación y permisos', () => {
    it('401 sin token', () => http.get('/api/projects').expect(401));

    it('un rol sin projects:create no puede crear (403)', () =>
      http.post('/api/projects').set(as(employee)).send(payload(0)).expect(403));
  });

  describe('crear', () => {
    it('crea con valores por defecto y devuelve las fechas como YYYY-MM-DD', async () => {
      const res = await http.post('/api/projects').set(as(admin)).send(payload(1)).expect(201);
      projectId = res.body.id;
      expect(res.body).toMatchObject({
        code: code(1),
        status: 'in_progress',
        progress: 0,
        startDate: '2026-10-02',
        endDate: '2026-11-30',
        description: null,
      });
    });

    it('guarda el correo del responsable normalizado (sin espacios, en minúsculas)', async () => {
      const res = await http
        .post('/api/projects')
        .set(as(admin))
        .send(payload(5, { ownerEmail: '  Responsable.E2E@Empresa.COM ' }))
        .expect(201);
      expect(res.body.ownerEmail).toBe('responsable.e2e@empresa.com');
    });

    it('el correo es opcional y queda en null', async () => {
      expect(
        (await http.get(`/api/projects/${projectId}`).set(as(admin)).expect(200)).body.ownerEmail,
      ).toBeNull();
    });

    it('400 con un correo inválido', async () => {
      await http.post('/api/projects').set(as(admin)).send(payload(6, { ownerEmail: 'no-es-correo' })).expect(400);
      await http.post('/api/projects').set(as(admin)).send(payload(6, { ownerEmail: 'a'.repeat(250) + '@x.co' })).expect(400);
    });

    it('409 con código duplicado en el mismo tenant', () =>
      http.post('/api/projects').set(as(admin)).send(payload(1)).expect(409));

    it('400 si el fin es anterior al inicio', () =>
      http
        .post('/api/projects')
        .set(as(admin))
        .send(payload(2, { startDate: '2026-12-01', endDate: '2026-11-01' }))
        .expect(400));

    it('400 con fecha inexistente', () =>
      http.post('/api/projects').set(as(admin)).send(payload(2, { startDate: '2026-02-30' })).expect(400));

    it('400 con campos desconocidos o inválidos', async () => {
      await http.post('/api/projects').set(as(admin)).send(payload(2, { hack: true })).expect(400);
      await http.post('/api/projects').set(as(admin)).send(payload(2, { progress: 101 })).expect(400);
      await http.post('/api/projects').set(as(admin)).send(payload(2, { status: 'otro' })).expect(400);
    });
  });

  describe('leer', () => {
    it('obtiene por id', async () => {
      const res = await http.get(`/api/projects/${projectId}`).set(as(admin)).expect(200);
      expect(res.body.code).toBe(code(1));
    });

    it('404 si no existe y 400 si el id no es un uuid', async () => {
      await http.get('/api/projects/00000000-0000-4000-8000-000000000000').set(as(admin)).expect(404);
      await http.get('/api/projects/no-es-uuid').set(as(admin)).expect(400);
    });

    it('lista con filtro de búsqueda, ordenamiento y paginación', async () => {
      await http.post('/api/projects').set(as(admin)).send(payload(3, { name: 'Zeta e2e' })).expect(201);

      const res = await http
        .get('/api/projects')
        .query({ search: `${PREFIX}-${run}`, sortBy: 'name', sortDir: 'desc', limit: 1, offset: 0 })
        .set(as(admin))
        .expect(200);
      expect(res.body.total).toBe(3);
      expect(res.body.items).toHaveLength(1);
      expect(res.body.items[0].name).toBe('Zeta e2e');
    });

    it('filtra por cliente y responsable sin distinguir mayúsculas', async () => {
      const res = await http
        .get('/api/projects')
        .query({ client: 'cliente e2e', owner: 'RESPONSABLE E2E', search: `${PREFIX}-${run}` })
        .set(as(admin))
        .expect(200);
      expect(res.body.total).toBe(3);
    });

    it('400 con un campo de ordenamiento fuera de la lista blanca', () =>
      http.get('/api/projects').query({ sortBy: 'tenant_id; DROP TABLE projects' }).set(as(admin)).expect(400));

    it('expone resumen y facetas (rutas antes de :id)', async () => {
      const summary = await http.get('/api/projects/summary').set(as(admin)).expect(200);
      expect(summary.body.total).toBeGreaterThanOrEqual(2);
      expect(Object.keys(summary.body.byStatus).sort()).toEqual(
        ['cancelled', 'completed', 'in_progress', 'not_started'],
      );

      const facets = await http.get('/api/projects/facets').set(as(admin)).expect(200);
      expect(facets.body.clients).toContain('Cliente E2E');
      expect(facets.body.owners).toContain('Responsable E2E');
    });
  });

  describe('actualizar', () => {
    it('modifica solo los campos enviados', async () => {
      const res = await http
        .patch(`/api/projects/${projectId}`)
        .set(as(admin))
        .send({ status: 'completed', progress: 100, description: 'Listo' })
        .expect(200);
      expect(res.body).toMatchObject({
        status: 'completed',
        progress: 100,
        description: 'Listo',
        name: 'Proyecto e2e 1',
      });
    });

    it('el avance se calcula con el trabajo hecho y se puede fijar a mano; «atención» cuenta lo vencido', async () => {
      const own = await http.post('/api/projects').set(as(admin)).send(payload(9)).expect(201);
      const id = own.body.id as string;
      const read = async () => (await http.get(`/api/projects/${id}`).set(as(admin)).expect(200)).body;
      const attention = async () => (await http.get('/api/projects/summary').set(as(admin)).expect(200)).body.attention;
      const edit = async (body: object) =>
        (await http.patch(`/api/projects/${id}`).set(as(admin)).send(body).expect(200)).body;
      const task = (status: string, dueDate = '2099-01-01') => ({ name: `Labor ${status}`, dueDate, status });
      expect(own.body).toMatchObject({ progress: 0, progressManual: false, workTotal: 0 });

      const before = await attention();
      await http.post(`/api/projects/${id}/tasks`).set(as(admin))
        .send({ tasks: [task('completed', '2026-01-01'), task('pending')] });
      const [assignment] = await dataSource.query(
        `INSERT INTO assignments (tenant_id, project_id, assignee_id, created_by, number, title, priority, status, due_date)
         SELECT p.tenant_id, p.id, u.id, u.id, n, 'Labor', 'Media', s, '2099-01-01'
           FROM projects p, users u, (VALUES (98001, 'pending'), (98002, 'cancelled')) v(n, s)
          WHERE p.id = $1 AND u.email = 'admin@demo.local' RETURNING id`,
        [id],
      );
      // La cancelada no cuenta: 1 de 3.
      expect(await read()).toMatchObject({ progress: 33, workDone: 1, workTotal: 3, progressManual: false });
      expect(await attention()).toBe(before);
      await dataSource.query(`UPDATE assignments SET due_date = '2026-01-01' WHERE id = $1`, [assignment.id]);
      expect(await attention()).toBe(before + 1);

      expect(await edit({ name: 'Otro nombre', progress: 33 })).toMatchObject({ progress: 33, progressManual: false });
      expect(await edit({ progressManual: true, progress: 80 })).toMatchObject({
        progress: 80, progressManual: true, progressAuto: 33,
      });
      expect(await edit({ name: 'Otro más' })).toMatchObject({ progress: 80, progressManual: true });
      const sorted = await http.get('/api/projects').query({ sortBy: 'progress', sortDir: 'desc' }).set(as(admin)).expect(200);
      const values = sorted.body.items.map((p: { progress: number }) => p.progress);
      expect(values).toEqual([...values].sort((a, b) => b - a));
      expect(await edit({ progressManual: false })).toMatchObject({ progress: 33, progressManual: false });
      await http.delete(`/api/projects/${id}`).set(as(admin)).expect(200);
    });

    it('description: null vacía la descripción', async () => {
      const res = await http.patch(`/api/projects/${projectId}`).set(as(admin)).send({ description: null }).expect(200);
      expect(res.body.description).toBeNull();
    });

    it('actualiza y vacía el correo del responsable', async () => {
      const set = await http.patch(`/api/projects/${projectId}`).set(as(admin)).send({ ownerEmail: 'Nuevo@Empresa.com' }).expect(200);
      expect(set.body.ownerEmail).toBe('nuevo@empresa.com');
      const cleared = await http.patch(`/api/projects/${projectId}`).set(as(admin)).send({ ownerEmail: null }).expect(200);
      expect(cleared.body.ownerEmail).toBeNull();
    });

    it('valida el rango de fechas contra el estado actual', () =>
      http.patch(`/api/projects/${projectId}`).set(as(admin)).send({ endDate: '2026-01-01' }).expect(400));

    it('409 al cambiar a un código que ya existe', () =>
      http.patch(`/api/projects/${projectId}`).set(as(admin)).send({ code: code(3) }).expect(409));

    it('registra la auditoría de los cambios', async () => {
      const rows = await dataSource.query(
        `SELECT action FROM audit_log WHERE entity_id = $1 ORDER BY created_at`,
        [projectId],
      );
      expect(rows.map((r: { action: string }) => r.action)).toEqual(
        expect.arrayContaining(['project.created', 'project.updated']),
      );
    });
  });

  describe('archivar', () => {
    it('un rol sin projects:archive no puede (403)', () =>
      http.delete(`/api/projects/${projectId}`).set(as(employee)).expect(403));

    it('archiva y deja de aparecer en get y list', async () => {
      const archived = await http.delete(`/api/projects/${projectId}`).set(as(admin)).expect(200);
      expect(archived.body).toEqual({ id: projectId, archivedAt: expect.any(String) });
      await http.get(`/api/projects/${projectId}`).set(as(admin)).expect(404);

      const res = await http
        .get('/api/projects')
        .query({ search: code(1) })
        .set(as(admin))
        .expect(200);
      expect(res.body.total).toBe(0);
    });

    it('404 al archivar dos veces', () => http.delete(`/api/projects/${projectId}`).set(as(admin)).expect(404));
  });
});
