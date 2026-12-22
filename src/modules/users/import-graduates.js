// Carga listas de egresados (p. ej. «DATOS DE ESTUDIANTES EGRESADOS 2026» de la
// Escuela Taller de la Chiquitanía) como perfiles de profesional/técnico.
//
// Cada persona queda con una cuenta «por activar» (`claimable`): no tiene
// contraseña utilizable y la toma quien se registre con ese mismo correo. Los
// menores de edad quedan con el perfil privado.
import { randomBytes } from 'node:crypto';
import { email as emailSchema } from './users.schemas.js';
import { normalize, readSheets } from '../directory/import-workbook.js';
import { hashPassword } from '../../lib/security.js';
import { newId } from '../../lib/text.js';
import { rows as selectRows, transaction } from '../../db/pool.js';
import { insertUser } from './users.repo.js';

export const ADULT_AGE = 18;

const HEADER_TOKENS = [
  ['email', 'CORREO'],
  ['name', 'ESTUDIANTE'],
  ['name', 'NOMBRE'],
  ['age', 'EDAD'],
  ['phone', 'CELULAR'],
  ['phone', 'TELEFONO'],
  ['area', 'ESPECIALIDAD'],
];
// «ITEM ESPECIFICO DE ESPECIALIDAD» también contiene «ESPECIALIDAD»: va primero.
const ITEM_TOKEN = 'ITEM';

// Especialidad del Excel → nombre bonito + oficio del catálogo.
const AREAS = [
  {
    match: 'CONSTRUCCION CIVIL PARA LA RESTAURACION',
    career: 'Construcción civil para la restauración',
    trade: 'Construcciones Civiles',
  },
  { match: 'CONSTRUCCION', career: 'Construcción civil', trade: 'Construcciones Civiles' },
  {
    match: 'GASTRONOMIA Y ALIMENTACION',
    career: 'Gastronomía y alimentación',
    trade: 'Cocina',
  },
  { match: 'GASTRONOMIA', career: 'Gastronomía', trade: 'Cocina' },
];

// Ítem específico → oficio adicional del catálogo (si corresponde).
const ITEM_TRADES = [
  ['HIDROSANITARIA', 'Plomería'],
  ['ELECTRIC', 'Electricidad'],
  ['PINTURA', 'Pintura'],
  ['REPOSTERIA', 'Repostería'],
  ['PANADERIA', 'Panadería'],
];

// Solo se corrige un nombre escrito todo en mayúsculas o todo en minúsculas.
const LOWER_WORDS = new Set(['de', 'del', 'la', 'las', 'los', 'y']);
export function tidyName(raw) {
  const s = raw.replace(/\s+/g, ' ').trim();
  if (s !== s.toUpperCase() && s !== s.toLowerCase()) return s;
  return s
    .toLocaleLowerCase('es')
    .split(' ')
    .map((w, i) => (i > 0 && LOWER_WORDS.has(w) ? w : w.charAt(0).toUpperCase() + w.slice(1)))
    .join(' ');
}

/** Teléfono boliviano en formato internacional sin «+» (591 + 8 dígitos). */
export function phoneIntl(raw) {
  const digits = String(raw ?? '').replace(/\D/g, '');
  if (/^[67]\d{7}$/.test(digits) || /^[2-4]\d{6,7}$/.test(digits)) return `591${digits}`;
  if (/^591\d{7,8}$/.test(digits)) return digits;
  return null;
}

function area(raw) {
  const key = normalize(raw).replace(/\s+/g, ' ').trim();
  const found = AREAS.find((a) => key.startsWith(a.match));
  return found ?? { career: raw.trim(), trade: null };
}

/**
 * Lee el Excel y devuelve `{ records, skipped }`. No toca la base de datos.
 * `institution` y `year` sirven para describir la formación en el perfil.
 */
export function parseGraduates(buffer, { institution, year }) {
  const records = [];
  const skipped = [];
  const seen = new Set();

  for (const sheet of readSheets(buffer)) {
    let headers = null;
    for (const { r, values } of sheet.rows) {
      const labels = Object.entries(values).map(([col, v]) => [col, normalize(v)]);
      // Encabezado: una celda que empieza con «CORREO» (no un correo que lo contenga)
      // y otra con la especialidad.
      const isHeader =
        labels.some(([, v]) => v.startsWith('CORREO') && !v.includes('@')) &&
        labels.some(([, v]) => v.includes('ESPECIALIDAD'));
      if (isHeader) {
        headers = {};
        for (const [col, label] of labels) {
          if (label.includes(ITEM_TOKEN)) {
            headers.item = col;
            continue;
          }
          for (const [field, token] of HEADER_TOKENS)
            if (label.includes(token) && !headers[field]) headers[field] = col;
        }
        continue;
      }
      if (!headers) continue;

      const get = (field) => (headers[field] ? (values[headers[field]] ?? '').trim() : '');
      const name = get('name');
      const rawEmail = get('email');
      if (!name && !rawEmail) continue; // Fila vacía.
      const where = `${sheet.name.trim()} fila ${r}`;

      const parsedEmail = emailSchema.safeParse(rawEmail);
      if (!name || !parsedEmail.success) {
        skipped.push({ where, reason: !name ? 'sin nombre' : 'correo inválido' });
        continue;
      }
      const email = parsedEmail.data;
      if (seen.has(email)) {
        skipped.push({ where, reason: 'correo repetido en el Excel' });
        continue;
      }
      seen.add(email);

      const age = Number.parseInt(get('age'), 10);
      const { career, trade } = area(get('area'));
      const item = get('item');
      const itemKey = normalize(item);
      const extra = ITEM_TRADES.find(([token]) => itemKey.includes(token))?.[1];
      const trades = [...new Set([trade, extra].filter(Boolean))];
      const formation = item ? `${career} (${item})` : career;

      records.push({
        email,
        name: tidyName(name),
        age: Number.isFinite(age) ? age : null,
        phoneIntl: phoneIntl(get('phone')),
        career,
        specialty: item || null,
        department: 'Santa Cruz',
        summary: `Formación técnica en ${formation} en la ${institution}, egreso ${year}.`,
        certificates: [`${formation} — ${institution}, egreso ${year}`],
        skills: item ? [item] : [],
        serviceCategories: trades,
        // Menores de edad: perfil privado hasta que lo decidan al activar la cuenta.
        isProfilePublic: Number.isFinite(age) && age >= ADULT_AGE,
        sourceSheet: sheet.name.trim(),
        sourceRow: r,
      });
    }
  }
  return { records, skipped };
}

/**
 * Crea las cuentas que todavía no existen (por correo). Idempotente: volver a
 * correrlo no duplica ni pisa a quien ya activó su cuenta.
 */
export async function loadGraduates(records, { source }) {
  const emails = records.map((r) => r.email);
  const existing = new Set(
    (
      await selectRows('SELECT email FROM users WHERE email = ANY(@emails)', {
        emails: ['text[]', emails],
      })
    ).map((r) => r.email),
  );
  const fresh = records.filter((r) => !existing.has(r.email));
  const result = {
    created: 0,
    alreadyExisted: existing.size,
    public: 0,
    private: 0,
  };
  if (!fresh.length) return result;

  // Nadie conoce esta contraseña: la cuenta solo se usa tras activarla.
  const lockedHash = await hashPassword(randomBytes(32).toString('base64url'));
  await transaction(async (tx) => {
    for (const r of fresh) {
      const id = newId();
      await insertUser(
        {
          ...r,
          id,
          role: 'seeker',
          passwordHash: lockedHash,
          isDemo: false,
          claimable: true,
          source,
        },
        tx,
      );
      result.created++;
      result[r.isProfilePublic ? 'public' : 'private']++;
    }
  });
  return result;
}
