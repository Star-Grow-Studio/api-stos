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
