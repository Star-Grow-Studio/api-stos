import dataSource from './data-source';
import * as argon2 from 'argon2';

const EMAIL = 'stargrow2025@gmail.com';
const FIRST_NAME = 'Star Grow';
const LAST_NAME = 'Studio';

async function readPassword(prompt: string): Promise<string> {
  if (!process.stdin.isTTY) throw new Error('Ejecuta este comando desde una terminal interactiva.');

  process.stdout.write(prompt);
  const stdin = process.stdin;
  stdin.setRawMode(true);
  stdin.resume();
  stdin.setEncoding('utf8');

  return new Promise((resolve, reject) => {
    let value = '';
    const finish = (error?: Error) => {
      stdin.setRawMode(false);
      stdin.pause();
      stdin.removeListener('data', onData);
      process.stdout.write('\n');
      if (error) reject(error);
      else resolve(value);
    };
    const onData = (key: string) => {
      if (key === '\u0003') return finish(new Error('Cancelado.'));
      if (key === '\r' || key === '\n') return finish();
      if (key === '\u007f' || key === '\b') {
        value = value.slice(0, -1);
        return;
      }
      if (key >= ' ' && key <= '~') value += key;
    };
    stdin.on('data', onData);
  });
}

async function main() {
  if (process.env.NODE_ENV !== 'production') {
    throw new Error('Por seguridad, define NODE_ENV=production antes de ejecutar el bootstrap.');
  }

  const password = await readPassword('Contraseña inicial (mínimo 12 caracteres): ');
  if (password.length < 12) throw new Error('La contraseña debe tener al menos 12 caracteres.');
  const confirmation = await readPassword('Confirma la contraseña: ');
  if (password !== confirmation) throw new Error('Las contraseñas no coinciden.');

  await dataSource.initialize();
  try {
    await dataSource.transaction(async (tx) => {
      const existing: { id: string }[] = await tx.query('SELECT id FROM users WHERE email = $1 FOR UPDATE', [EMAIL]);
      if (existing.length) throw new Error(`Ya existe una cuenta para ${EMAIL}; no se hicieron cambios.`);

      const roles: { id: string }[] = await tx.query(
        `SELECT id FROM roles WHERE code = 'super_admin' AND scope = 'platform' AND is_active`,
      );
      if (!roles[0]) throw new Error('No existe el rol activo super_admin; ejecuta primero las migraciones y sincronización del catálogo.');

      const passwordHash = await argon2.hash(password);
      const users: { id: string }[] = await tx.query(
        `INSERT INTO users (email, password_hash, first_name, last_name, must_change_password)
         VALUES ($1, $2, $3, $4, true) RETURNING id`,
        [EMAIL, passwordHash, FIRST_NAME, LAST_NAME],
      );
      const userId = users[0].id;
      await tx.query('INSERT INTO platform_admins (user_id, role_id) VALUES ($1, $2)', [userId, roles[0].id]);
      await tx.query(
        `INSERT INTO audit_log (actor_id, action, entity_type, entity_id, metadata)
         VALUES ($1, 'platform_admin.bootstrapped', 'platform_admin', $1, $2::jsonb)`,
        [userId, JSON.stringify({ email: EMAIL, source: 'one_time_bootstrap' })],
      );
    });
    process.stdout.write(`Superadministrador creado para ${EMAIL}. Inicia sesión y cambia la contraseña.\n`);
  } finally {
    await dataSource.destroy();
  }
}

main().catch((error: unknown) => {
  process.stderr.write(`${error instanceof Error ? error.message : 'Falló el bootstrap.'}\n`);
  process.exitCode = 1;
});
