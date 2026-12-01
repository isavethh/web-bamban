// Carga los datos de demostración (idempotente) y, si están ADMIN_EMAIL y
// ADMIN_PASSWORD, la cuenta del panel de gestión.
//   npm run db:seed
import { env } from '../src/config/env.js';
import { ensureAdmin, seedDemo } from '../src/db/seed/seed.js';
import { closePool } from '../src/db/pool.js';

try {
  await seedDemo();
  await ensureAdmin({ email: env.ADMIN_EMAIL, password: env.ADMIN_PASSWORD, name: env.ADMIN_NAME });
} catch (err) {
  console.error(err);
  process.exitCode = 1;
} finally {
  await closePool();
}
