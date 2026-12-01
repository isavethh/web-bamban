import { z } from 'zod';

const blankAsMissing = (schema) => z.preprocess((v) => (v === '' ? undefined : v), schema);

const bool = z.enum(['true', 'false', '1', '0']).transform((v) => v === 'true' || v === '1');

const schema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  PORT: z.coerce.number().int().positive().default(3000),
  LOG_LEVEL: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent']).default('info'),

  // Cadena de conexión de PostgreSQL: postgresql://usuario:clave@host:5432/base
  DATABASE_URL: z
    .string()
    .regex(/^postgres(ql)?:\/\//, 'DATABASE_URL debe empezar con postgresql://'),
  // TLS hacia la base. Los proveedores gestionados lo exigen; en local, false.
  DB_SSL: bool.default(true),
  DB_POOL_MAX: z.coerce.number().int().positive().max(50).default(5),

  JWT_SECRET: z.string().min(32, 'JWT_SECRET debe tener al menos 32 caracteres'),
  JWT_EXPIRES_IN: z.string().default('7d'),

  // Lista separada por comas. Vacía = sin CORS (solo mismo origen).
  CORS_ORIGINS: z.string().default(''),

  // Permite el ingreso directo con las cuentas de demostración.
  DEMO_LOGIN_ENABLED: bool.default(false),

  // Cuenta del panel de gestión. Si están definidas, el seed la crea (o le
  // repone la contraseña). El correo no debe delatar que es la cuenta de gestión.
  ADMIN_EMAIL: blankAsMissing(z.string().trim().toLowerCase().email().optional()),
  ADMIN_PASSWORD: blankAsMissing(
    z.string().min(10, 'ADMIN_PASSWORD debe tener al menos 10 caracteres').optional(),
  ),
  ADMIN_NAME: z.string().trim().min(1).max(150).default('Equipo ChurAPP'),

  OPENAI_API_KEY: z.string().optional(),
  OPENAI_MODEL: z.string().default('gpt-5-mini'),
});

function load() {
  const parsed = schema.safeParse(process.env);
  if (!parsed.success) {
    const detail = parsed.error.issues.map((i) => `  - ${i.path.join('.')}: ${i.message}`);
    throw new Error(`Configuración inválida:\n${detail.join('\n')}`);
  }
  const env = parsed.data;
  return {
    ...env,
    corsOrigins: env.CORS_ORIGINS.split(',')
      .map((o) => o.trim())
      .filter(Boolean),
    isProduction: env.NODE_ENV === 'production',
    isTest: env.NODE_ENV === 'test',
  };
}

export const env = load();
