import type { DataSource } from 'typeorm';

const DEMO = `(SELECT id FROM tenants WHERE slug = 'demo')`;

/**
 * Las reglas de la empresa de demostración se pueden cambiar desde la app: las pruebas
 * corren con las de fábrica y devuelven las que había.
 */
export async function useDefaultRules(db: DataSource): Promise<() => Promise<unknown>> {
  const [row] = await db.query(`SELECT operations FROM tenant_settings WHERE tenant_id = ${DEMO}`);
  if (!row) return async () => undefined;
  const set = (operations: unknown) =>
    db.query(`UPDATE tenant_settings SET operations = $1 WHERE tenant_id = ${DEMO}`, [JSON.stringify(operations)]);
  await set({});
  return () => set(row.operations);
}

/** Borra los avisos que las pruebas dejaron en los usuarios de demostración. Va antes de borrar el proyecto. */
export function forgetNotifications(db: DataSource, projectId: string): Promise<unknown> {
  return db.query(
    `DELETE FROM notifications n
      WHERE n.url IN (SELECT '/app/requests/' || id FROM requests WHERE project_id = $1)
         OR n.url IN (SELECT '/app/assignments/' || id FROM assignments WHERE project_id = $1)
         OR (n.url = '/app/assignments' AND EXISTS (
              SELECT 1 FROM assignments a
               WHERE a.project_id = $1 AND a.tenant_id = n.tenant_id AND n.created_at >= a.created_at
                 AND n.title = 'A-' || lpad(a.number::text, 3, '0') || ' reasignada'))`,
    [projectId],
  );
}
