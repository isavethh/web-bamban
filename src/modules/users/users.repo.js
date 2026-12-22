import { sql, one, rows, query } from '../../db/pool.js';
import { parseJson } from '../../lib/text.js';

// Campos de lista que viven en la columna JSON `details`.
export const DETAIL_FIELDS = [
  'languages',
  'certificates',
  'skills',
  'experiences',
  'serviceCategories',
  'previousWorks',
  'reviews',
];

// Nombre en la API → columna.
const COLUMNS = {
  name: 'name',
  email: 'email',
  phoneIntl: 'phone',
  city: 'city',
  department: 'department',
  province: 'province',
  photoBase64: 'photo',
  career: 'career',
  specialty: 'specialty',
  summary: 'summary',
  companyName: 'company_name',
  taxId: 'tax_id',
  isProfilePublic: 'is_profile_public',
};

/** Fila de `users` → perfil con la forma de `UserProfile` del frontend. */
export function toProfile(row, { includePrivate = true } = {}) {
  const details = parseJson(row.details, {});
  const profile = {
    id: row.id,
    role: row.role,
    name: row.name,
    email: row.email,
    phoneIntl: row.phone,
    city: row.city,
    department: row.department,
    province: row.province,
    photoBase64: row.photo,
    career: row.career,
    specialty: row.specialty,
    summary: row.summary,
    isProfilePublic: Boolean(row.is_profile_public),
    rating: row.rating === null ? null : Number(row.rating),
    companyName: row.company_name,
    taxId: row.tax_id,
    isEmployerVerified: Boolean(row.is_employer_verified),
  };
  for (const f of DETAIL_FIELDS) profile[f] = details[f] ?? null;
  // Rubro y tipo de la empresa (vienen de business_profiles).
  profile.businessSector = row.business_sector ?? null;
  profile.businessType = row.business_type ?? null;
  if (!includePrivate) delete profile.taxId;
  return profile;
}

const USER_SELECT = `
  SELECT u.*, b.sector AS business_sector, b.business_type
  FROM users u LEFT JOIN business_profiles b ON b.user_id = u.id`;

export const findById = (id, executor) => one(`${USER_SELECT} WHERE u.id = @id`, { id }, executor);

export const findByEmail = (email, executor) =>
  one(`${USER_SELECT} WHERE u.email = @email`, { email }, executor);

export async function insertUser(user, executor) {
  await query(
    `INSERT INTO users (id, email, password_hash, role, name, phone, city, department, province,
       photo, career, specialty, summary, company_name, tax_id, is_employer_verified,
       is_profile_public, rating, details, is_demo, claimable, source)
     VALUES (@id, @email, @passwordHash, @role, @name, @phone, @city, @department, @province,
       @photo, @career, @specialty, @summary, @companyName, @taxId, @verified,
       @isPublic, @rating, @details, @isDemo, @claimable, @source)`,
    {
      id: user.id,
      email: user.email,
      passwordHash: user.passwordHash,
      role: user.role,
      name: user.name,
      phone: user.phoneIntl ?? null,
      city: user.city ?? null,
      department: user.department ?? null,
      province: user.province ?? null,
      photo: [sql.Text, user.photoBase64 ?? null],
      career: user.career ?? null,
      specialty: user.specialty ?? null,
      summary: user.summary ?? null,
      companyName: user.companyName ?? null,
      taxId: user.taxId ?? null,
      verified: [sql.Bool, Boolean(user.isEmployerVerified)],
      isPublic: [sql.Bool, user.isProfilePublic ?? true],
      rating: [sql.Numeric, user.rating ?? null],
      details: [sql.Text, JSON.stringify(pickDetails(user))],
      isDemo: [sql.Bool, Boolean(user.isDemo)],
      claimable: [sql.Bool, Boolean(user.claimable)],
      source: [sql.Text, user.source ?? null],
    },
    executor,
  );
}

function pickDetails(source, base = {}) {
  const details = { ...base };
  for (const f of DETAIL_FIELDS) if (source[f] !== undefined) details[f] = source[f];
  return details;
}

/** Actualiza solo los campos presentes en `changes`. */
export async function updateUser(id, changes) {
  const current = await findById(id);
  if (!current) return null;
  const sets = [];
  const params = { id };
  for (const [field, column] of Object.entries(COLUMNS)) {
    if (changes[field] === undefined) continue;
    sets.push(`${column} = @${field}`);
    params[field] =
      field === 'photoBase64'
        ? [sql.Text, changes[field]]
        : field === 'isProfilePublic'
          ? [sql.Bool, changes[field]]
          : changes[field];
  }
  if (DETAIL_FIELDS.some((f) => changes[f] !== undefined)) {
    sets.push('details = @details');
    params.details = [
      sql.Text,
      JSON.stringify(pickDetails(changes, parseJson(current.details, {}))),
    ];
  }
  if (sets.length) {
    sets.push('updated_at = now()');
    await query(`UPDATE users SET ${sets.join(', ')} WHERE id = @id`, params);
  }
  return findById(id);
}

export const updatePassword = (id, passwordHash) =>
  query('UPDATE users SET password_hash = @passwordHash, updated_at = now() WHERE id = @id', {
    id,
    passwordHash,
  });

/**
 * Activa una cuenta cargada desde una lista (egresados): le pone la contraseña
 * que eligió la persona y completa los datos que la lista no traía. Solo si
 * nadie entró nunca a esa cuenta. Devuelve false si ya no se puede activar.
 */
export async function claimAccount(id, passwordHash, fill = {}) {
  const row = await one(
    `UPDATE users SET password_hash = @passwordHash, claimable = FALSE,
       phone = COALESCE(phone, @phone), city = COALESCE(city, @city),
       province = COALESCE(province, @province), photo = COALESCE(photo, @photo),
       updated_at = now()
     WHERE id = @id AND claimable AND login_count = 0
     RETURNING id`,
    {
      id,
      passwordHash,
      phone: [sql.Text, fill.phoneIntl ?? null],
      city: [sql.Text, fill.city ?? null],
      province: [sql.Text, fill.province ?? null],
      photo: [sql.Text, fill.photoBase64 ?? null],
    },
  );
  return Boolean(row);
}

/** Anota un ingreso (para el panel de gestión: quién usa la plataforma). */
export const touchLogin = (id) =>
  query(
    `UPDATE users SET login_count = login_count + 1, last_login_at = now(), last_seen_at = now()
     WHERE id = @id`,
    { id },
  );

/** Última vez que abrió la app; como mucho una escritura cada 5 minutos. */
export const touchSeen = (id) =>
  query(
    `UPDATE users SET last_seen_at = now()
     WHERE id = @id AND (last_seen_at IS NULL OR last_seen_at < now() - interval '5 minutes')`,
    { id },
  );

export const listPublic = (role) =>
  rows(
    `${USER_SELECT}
     WHERE u.is_profile_public AND u.role <> 'admin' AND (@role IS NULL OR u.role = @role)
     ORDER BY u.rating DESC NULLS LAST, u.name`,
    { role: [sql.Text, role ?? null] },
  );
