import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { DataSource } from 'typeorm';
import { AppModule } from '../src/app.module';
import { configureApp } from '../src/app.setup';
import { ReportScheduler } from '../src/modules/reports/report-scheduler.service';

const DEMO = `(SELECT id FROM tenants WHERE slug = 'demo')`;
const TYPES = ['weekly_progress', 'monthly_executive', 'quality_audit', 'evidence_summary'];

describe('Informes (e2e)', () => {
  let app: INestApplication;
  let db: DataSource;
  let http: ReturnType<typeof request>;
  let admin: string;
  let employee: string;
  let saved: unknown;
  const created: string[] = [];
  const as = (token: string) => ({ Authorization: `Bearer ${token}` });
  const login = async (email: string) =>
    (await http.post('/api/auth/login').send({ email, password: 'Dev12345!' })).body.accessToken as string;
  const period = { periodStart: '2020-01-01', periodEnd: '2035-12-31' };

  const generate = async (body: object) => {
    const response = await http.post('/api/reports').set(as(admin)).send({ ...period, ...body }).expect(201);
    created.push(response.body.id);
    return response.body.id as string;
  };

  const ready = async (id: string) => {
    for (let attempt = 0; attempt < 50; attempt++) {
      const list = await http.get('/api/reports').set(as(admin)).expect(200);
      const report = list.body.find((r: { id: string }) => r.id === id);
      if (report.status !== 'generating') return report;
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    throw new Error('El informe no terminó');
  };

  /** Binario completo: supertest no lo acumula solo para estos tipos. */
  const download = (id: string, format: string) =>
    http.get(`/api/reports/${id}/download?format=${format}`).set(as(admin)).buffer(true)
      .parse((res, done) => {
        const chunks: Buffer[] = [];
        res.on('data', (chunk: Buffer) => chunks.push(chunk));
        res.on('end', () => done(null, Buffer.concat(chunks)));
      }).expect(200);

  beforeAll(async () => {
    const module = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = module.createNestApplication();
    configureApp(app);
    await app.init();
    db = app.get(DataSource);
    [saved] = await db.query(`SELECT reports FROM tenant_settings WHERE tenant_id = ${DEMO}`);
    await db.query(`UPDATE tenant_settings SET reports = '{}' WHERE tenant_id = ${DEMO}`);
    http = request(app.getHttpServer());
    admin = await login('admin@demo.local');
    employee = await login('employee@demo.local');
  });

  afterAll(async () => {
    await db.query(`DELETE FROM reports WHERE id = ANY($1::uuid[])`, [created]);
    if (saved) {
      await db.query(`UPDATE tenant_settings SET reports = $1 WHERE tenant_id = ${DEMO}`, [
        JSON.stringify((saved as { reports: unknown }).reports),
      ]);
    }
    await app.close();
  });

  it.each(TYPES)('genera y descarga %s en PDF y Excel', async (type) => {
    const id = await generate({ type, format: 'PDF' });
    const report = await ready(id);
    expect(report.status).toBe('ready');
    expect(report.fileSizeBytes).toBeGreaterThan(500);
    expect(report.summaryMetrics).toHaveProperty('complianceRate');

    const pdf = await download(id, 'PDF');
    expect((pdf.body as Buffer).subarray(0, 4).toString()).toBe('%PDF');
    const excel = await download(id, 'EXCEL');
    expect((excel.body as Buffer).subarray(0, 2).toString()).toBe('PK');
    expect((await ready(id)).downloadCount).toBe(2);
  });

  it('rechaza un periodo invertido y no deja generar a quien ejecuta labores', async () => {
    await http.post('/api/reports').set(as(admin))
      .send({ type: 'quality_audit', format: 'PDF', periodStart: '2030-02-01', periodEnd: '2030-01-01' }).expect(400);
    await http.post('/api/reports').set(as(employee))
      .send({ ...period, type: 'quality_audit', format: 'PDF' }).expect(403);
    await http.get('/api/reports').set(as(employee)).expect(403);
  });

  it('guarda las opciones de la empresa y las aplica', async () => {
    const options = (await http.get('/api/settings/reports').set(as(admin)).expect(200)).body;
    await http.put('/api/settings/reports').set(as(admin))
      .send({ ...options, sections: { ...options.sections, quality_audit: [] } }).expect(400);
    const updated = await http.put('/api/settings/reports').set(as(admin)).send({
      ...options,
      header: 'Encabezado propio',
      signatures: ['Interventoría', ' '],
      sections: { ...options.sections, quality_audit: ['nonCompliances', 'inventada'] },
    }).expect(200);
    expect(updated.body.signatures).toEqual(['Interventoría']);
    expect(updated.body.sections.quality_audit).toEqual(['nonCompliances']);

    const id = await generate({ type: 'quality_audit', format: 'EXCEL' });
    expect((await ready(id)).header).toBe('Encabezado propio');
    await http.delete(`/api/reports/${id}`).set(as(admin)).expect(204);
  });

  it('genera lo programado una sola vez y rechaza una programación inválida', async () => {
    const options = (await http.get('/api/settings/reports').set(as(admin)).expect(200)).body;
    const weekly = { frequency: 'weekly', day: 1, format: 'PDF', perProject: false };
    const save = (schedule: object) =>
      http.put('/api/settings/reports').set(as(admin))
        .send({ ...options, schedules: { ...options.schedules, weekly_progress: schedule } });
    await save({ ...weekly, day: 9 }).expect(400);
    await save(weekly).expect(200);
    await db.query(`DELETE FROM report_schedule_runs WHERE tenant_id = ${DEMO}`);

    const scheduler = app.get(ReportScheduler);
    // 2035-01-01 es lunes; lejos de los datos reales.
    expect(await scheduler.run('2035-01-01')).toBe(1);
    expect(await scheduler.run('2035-01-01')).toBe(0);
    expect(await scheduler.run('2035-01-02')).toBe(0);

    const list = await http.get('/api/reports').set(as(admin)).expect(200);
    const report = list.body.find((r: { periodStart: string }) => r.periodStart === '2034-12-25');
    created.push(report.id);
    expect(report).toMatchObject({ status: 'ready', scheduled: true, authorName: 'Automático', periodEnd: '2034-12-31' });
    await db.query(`DELETE FROM report_schedule_runs WHERE tenant_id = ${DEMO}`);
  });
});
