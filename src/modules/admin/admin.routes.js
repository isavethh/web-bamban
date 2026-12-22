import { Router } from 'express';
import { z } from 'zod';
import { requireAuth } from '../../middleware/auth.js';
import { validate } from '../../middleware/validate.js';
import { conflict, forbidden, notFound } from '../../lib/errors.js';
import { likeEscape, parseJson, searchText } from '../../lib/text.js';
import { one, query, rows, sql } from '../../db/pool.js';
import { SECTORS, sectorById } from '../business/catalog.js';
import * as users from '../users/users.repo.js';
import { ROLES } from '../users/users.schemas.js';

// ───────────────────────── Catálogo público de profesiones

export const professionsRouter = Router();

/** Profesiones universitarias y oficios: los usa el perfil y el directorio. */
professionsRouter.get('/', async (_req, res) => {
  res.json(await rows('SELECT id, name, kind FROM professions ORDER BY name'));
});

// ───────────────────────── Panel de gestión

/** Solo la cuenta de gestión; el rol se lee de la base, no del token. */
async function requireAdmin(req, _res, next) {
  const me = await users.findById(req.auth.id);
  if (!me || me.role !== 'admin') return next(forbidden());
  req.admin = me;
  next();
}

export const adminRouter = Router();
adminRouter.use(requireAuth('user'), requireAdmin);

// Cuánto pesa cada acción en el índice de actividad.
const WEIGHTS = {
  posts: 3,
  comments: 2,
  likes: 1,
  applications: 3,
  inquiriesSent: 2,
  inquiriesReplied: 2,
  opportunities: 4,
  offerings: 2,
  promotions: 2,
  stores: 3,
  logins: 1,
};

const ACTIVITY = `
  SELECT u.id,
    (SELECT count(*) FROM posts p WHERE p.author_id = u.id)::int AS posts,
    (SELECT count(*) FROM post_comments c WHERE c.author_id = u.id)::int AS comments,
    (SELECT count(*) FROM post_likes l WHERE l.actor_id = u.id)::int AS likes,
    (SELECT count(*) FROM applications a WHERE a.applicant_user_id = u.id)::int AS applications,
    (SELECT count(*) FROM inquiries i WHERE i.from_user_id = u.id)::int AS inquiries_sent,
    (SELECT count(*) FROM inquiries i
      WHERE i.to_user_id = u.id AND i.status <> 'nueva')::int AS inquiries_replied,
    (SELECT count(*) FROM opportunities o WHERE o.owner_user_id = u.id)::int AS opportunities,
    (SELECT count(*) FROM offerings f WHERE f.owner_user_id = u.id)::int AS offerings,
    (SELECT count(*) FROM promotions m WHERE m.owner_user_id = u.id)::int AS promotions,
    (SELECT count(*) FROM stores s WHERE s.owner_user_id = u.id)::int AS stores,
    u.login_count AS logins
  FROM users u`;

const SCORE = Object.entries(WEIGHTS)
  .map(([k, w]) => `${w} * a.${k.replace(/[A-Z]/g, (c) => `_${c.toLowerCase()}`)}`)
  .join(' + ');

function toActivity(r) {
  const activity = {
    posts: r.posts,
    comments: r.comments,
    likes: r.likes,
    applications: r.applications,
    inquiriesSent: r.inquiries_sent,
    inquiriesReplied: r.inquiries_replied,
    opportunities: r.opportunities,
    offerings: r.offerings,
    promotions: r.promotions,
    stores: r.stores,
    logins: r.logins,
  };
  activity.score = Object.entries(WEIGHTS).reduce((sum, [k, w]) => sum + w * activity[k], 0);
  return activity;
}

/** Resumen de una persona para las listas (sin foto en base64: pesa). */
function toSummary(r) {
  const details = parseJson(r.details, {});
  return {
    id: r.id,
    role: r.role,
    name: r.name,
    email: r.email,
    phoneIntl: r.phone,
    city: r.city,
    department: r.department,
    companyName: r.company_name,
    headline: r.specialty ?? r.career ?? null,
    serviceCategories: details.serviceCategories ?? [],
    isProfilePublic: Boolean(r.is_profile_public),
    isEmployerVerified: Boolean(r.is_employer_verified),
    isDemo: Boolean(r.is_demo),
    // Cargada desde una lista (egresados) y todavía sin activar.
    isPendingClaim: Boolean(r.claimable),
    source: r.source ?? null,
    hasPhoto: Boolean(r.photo),
    businessSector: r.business_sector ?? null,
    businessType: r.business_type ?? null,
    createdAt: r.created_at,
    lastLoginAt: r.last_login_at,
    lastSeenAt: r.last_seen_at,
    activity: toActivity(r),
  };
}

const PEOPLE = `
  WITH a AS (${ACTIVITY})
  SELECT u.*, b.sector AS business_sector, b.business_type, a.*, (${SCORE}) AS score
  FROM users u
  JOIN a ON a.id = u.id
  LEFT JOIN business_profiles b ON b.user_id = u.id`;

adminRouter.get('/overview', async (_req, res) => {
  const [totals] = await rows(`
    SELECT
      count(*) FILTER (WHERE role <> 'admin')::int AS users,
      count(*) FILTER (WHERE role <> 'admin' AND created_at > now() - interval '7 days')::int
        AS new7,
      count(*) FILTER (WHERE role <> 'admin' AND created_at > now() - interval '30 days')::int
        AS new30,
      count(*) FILTER (WHERE role <> 'admin' AND last_seen_at > now() - interval '7 days')::int
        AS active7,
      count(*) FILTER (WHERE role <> 'admin' AND NOT is_demo)::int AS real_users
    FROM users`);
  const byRole = await rows(
    `SELECT role, count(*)::int AS count FROM users WHERE role <> 'admin' GROUP BY role`,
  );
  const bySector = await rows(
    'SELECT sector, count(*)::int AS count FROM business_profiles GROUP BY sector',
  );
  const signups = await rows(`
    SELECT to_char(d, 'YYYY-MM-DD') AS day,
      (SELECT count(*) FROM users u
        WHERE u.role <> 'admin' AND u.created_at >= d AND u.created_at < d + interval '1 day')::int
        AS count
    FROM generate_series(date_trunc('day', now()) - interval '13 days',
                         date_trunc('day', now()), interval '1 day') AS d
    ORDER BY d`);
  const [content] = await rows(`
    SELECT
      (SELECT count(*) FROM opportunities)::int AS opportunities,
      (SELECT count(*) FROM applications)::int AS applications,
      (SELECT count(*) FROM posts)::int AS posts,
      (SELECT count(*) FROM inquiries)::int AS inquiries,
      (SELECT count(*) FROM stores)::int AS stores,
      (SELECT count(*) FROM offerings)::int AS offerings,
      (SELECT count(*) FROM professions WHERE kind = 'profesion')::int AS professions,
      (SELECT count(*) FROM professions WHERE kind = 'oficio')::int AS trades`);
  const counts = Object.fromEntries(byRole.map((r) => [r.role, r.count]));
  const sectorCounts = Object.fromEntries(bySector.map((r) => [r.sector, r.count]));
  res.json({
    users: {
      total: totals.users,
      real: totals.real_users,
      newLast7Days: totals.new7,
      newLast30Days: totals.new30,
      activeLast7Days: totals.active7,
      byRole: Object.fromEntries(ROLES.map((r) => [r, counts[r] ?? 0])),
      signupsByDay: signups,
    },
    businesses: {
      total: bySector.reduce((s, r) => s + r.count, 0),
      bySector: SECTORS.map((s) => ({ id: s.id, label: s.label, count: sectorCounts[s.id] ?? 0 })),
    },
    content,
  });
});

const usersQuery = z.object({
  role: z.enum(ROLES).optional(),
  q: z.string().trim().max(100).optional(),
  sort: z.enum(['recent', 'active', 'name', 'lastSeen']).default('recent'),
  includeDemo: z.enum(['true', 'false']).default('true'),
  limit: z.coerce.number().int().min(1).max(200).default(50),
  offset: z.coerce.number().int().min(0).default(0),
});

const ORDER = {
  recent: 'u.created_at DESC',
  active: 'score DESC, u.last_seen_at DESC NULLS LAST',
  name: 'u.name',
  lastSeen: 'u.last_seen_at DESC NULLS LAST',
};

adminRouter.get('/users', validate({ query: usersQuery }), async (req, res) => {
  const { role, q, sort, includeDemo, limit, offset } = req.valid.query;
  const where = [`u.role <> 'admin'`, '(@role IS NULL OR u.role = @role)'];
  if (includeDemo === 'false') where.push('NOT u.is_demo');
  const params = { role: [sql.Text, role ?? null], limit, offset };
  if (q) {
    // Busca en nombre, correo, empresa, ciudad, especialidad y oficios.
    params.q = `%${likeEscape(searchText(q))}%`;
    where.push(`translate(lower(concat_ws(' ', u.name, u.email, u.company_name, u.city,
      u.department, u.specialty, u.career, u.details)),
      'áéíóúüñ', 'aeiouun') LIKE @q`);
  }
  const filter = where.join(' AND ');
  const total = await one(`SELECT count(*)::int AS n FROM users u WHERE ${filter}`, params);
  const list = await rows(
    `${PEOPLE} WHERE ${filter} ORDER BY ${ORDER[sort]} LIMIT @limit OFFSET @offset`,
    params,
  );
  res.json({ total: total.n, items: list.map(toSummary) });
});

adminRouter.get('/users/:id', async (req, res) => {
  const row = await one(`${PEOPLE} WHERE u.id = @id AND u.role <> 'admin'`, { id: req.params.id });
  if (!row) throw notFound('Persona no encontrada.');
  const [business, storeList, cv, opportunities, recentPosts] = await Promise.all([
    one('SELECT * FROM business_profiles WHERE user_id = @id', { id: row.id }),
    rows('SELECT id, name, slug, category, city FROM stores WHERE owner_user_id = @id', {
      id: row.id,
    }),
    one('SELECT slug, updated_at FROM cvs WHERE user_id = @id', { id: row.id }),
    rows(
      `SELECT id, title, type, published_at FROM opportunities WHERE owner_user_id = @id
       ORDER BY published_at DESC LIMIT 10`,
      { id: row.id },
    ),
    rows(
      `SELECT id, kind, body, created_at FROM posts WHERE author_id = @id
       ORDER BY created_at DESC LIMIT 5`,
      { id: row.id },
    ),
  ]);
  const sector = business && sectorById(business.sector);
  res.json({
    ...toSummary(row),
    profile: users.toProfile(row),
    business: business && {
      sector: business.sector,
      sectorLabel: sector?.label ?? business.sector,
      businessType: business.business_type,
      typeLabel: sector?.types.find((t) => t.id === business.business_type)?.label ?? null,
      tagline: business.tagline,
      city: business.city,
      department: business.department,
      phone: business.phone,
      email: business.email,
      website: business.website,
    },
    stores: storeList,
    cv: cv && { slug: cv.slug, updatedAt: cv.updated_at },
    opportunities,
    recentPosts,
  });
});

const updateUserBody = z
  .object({ isEmployerVerified: z.boolean(), isProfilePublic: z.boolean() })
  .partial()
  .refine((b) => Object.keys(b).length > 0, 'Nada que cambiar.');

adminRouter.patch('/users/:id', validate({ body: updateUserBody }), async (req, res) => {
  const { isEmployerVerified, isProfilePublic } = req.valid.body;
  const updated = await one(
    `UPDATE users SET
       is_employer_verified = COALESCE(@verified, is_employer_verified),
       is_profile_public = COALESCE(@public, is_profile_public),
       updated_at = now()
     WHERE id = @id AND role <> 'admin'
     RETURNING id`,
    {
      id: req.params.id,
      verified: [sql.Bool, isEmployerVerified ?? null],
      public: [sql.Bool, isProfilePublic ?? null],
    },
  );
  if (!updated) throw notFound('Persona no encontrada.');
  const row = await one(`${PEOPLE} WHERE u.id = @id`, { id: updated.id });
  res.json(toSummary(row));
});

adminRouter.get(
  '/businesses',
  validate({ query: z.object({ sector: z.string().max(40).optional() }) }),
  async (req, res) => {
    const list = await rows(
      `${PEOPLE.replace('LEFT JOIN business_profiles', 'JOIN business_profiles')}
       WHERE (@sector IS NULL OR b.sector = @sector)
       ORDER BY b.sector, b.business_type, coalesce(u.company_name, u.name)`,
      { sector: [sql.Text, req.valid.query.sector ?? null] },
    );
    const counts = await rows(
      `SELECT sector, business_type, count(*)::int AS count
       FROM business_profiles GROUP BY sector, business_type`,
    );
    const countOf = (s, t) =>
      counts
        .filter((c) => c.sector === s && (t === undefined || c.business_type === t))
        .reduce((n, c) => n + c.count, 0);
    res.json({
      sectors: SECTORS.map((s) => ({
        id: s.id,
        label: s.label,
        count: countOf(s.id),
        types: s.types.map((t) => ({ id: t.id, label: t.label, count: countOf(s.id, t.id) })),
      })),
      items: list.map((r) => {
        const sector = sectorById(r.business_sector);
        return {
          ...toSummary(r),
          sectorLabel: sector?.label ?? r.business_sector,
          typeLabel: sector?.types.find((t) => t.id === r.business_type)?.label ?? null,
        };
      }),
    });
  },
);

// ── Profesiones y oficios

adminRouter.get('/professions', async (_req, res) => {
  // Cuántos perfiles eligieron cada una (para no borrar a ciegas).
  const list = await rows(`
    SELECT p.id, p.name, p.kind, p.created_at,
      (SELECT count(*) FROM users u
        WHERE u.role <> 'admin'
          AND u.details::jsonb -> 'serviceCategories' ? p.name)::int AS profiles
    FROM professions p ORDER BY p.name`);
  res.json(
    list.map((p) => ({
      id: p.id,
      name: p.name,
      kind: p.kind,
      createdAt: p.created_at,
      profiles: p.profiles,
    })),
  );
});

const professionBody = z.object({
  name: z.string().trim().min(2, 'Escribe el nombre.').max(120),
  kind: z.enum(['profesion', 'oficio']),
});

async function assertUnique(name, exceptId = null) {
  const other = await one(
    'SELECT id FROM professions WHERE lower(name) = lower(@name) AND id <> coalesce(@except, -1)',
    { name, except: [sql.Int, exceptId] },
  );
  if (other) throw conflict('Ya existe con ese nombre.');
}

adminRouter.post('/professions', validate({ body: professionBody }), async (req, res) => {
  const { name, kind } = req.valid.body;
  await assertUnique(name);
  const row = await one(
    `INSERT INTO professions (name, kind, created_by) VALUES (@name, @kind, @by)
     RETURNING id, name, kind, created_at`,
    { name, kind, by: req.admin.id },
  );
  res.status(201).json({
    id: row.id,
    name: row.name,
    kind: row.kind,
    createdAt: row.created_at,
    profiles: 0,
  });
});

const idParam = z.object({ id: z.coerce.number().int().positive() });

adminRouter.patch(
  '/professions/:id',
  validate({ params: idParam, body: professionBody.partial() }),
  async (req, res) => {
    const { id } = req.valid.params;
    const { name, kind } = req.valid.body;
    const current = await one('SELECT id, name FROM professions WHERE id = @id', { id });
    if (!current) throw notFound('No existe.');
    if (name) await assertUnique(name, id);
    const row = await one(
      `UPDATE professions SET name = COALESCE(@name, name), kind = COALESCE(@kind, kind)
       WHERE id = @id RETURNING id, name, kind`,
      { id, name: [sql.Text, name ?? null], kind: [sql.Text, kind ?? null] },
    );
    // Los perfiles guardan el nombre: si cambia, se renombra también en ellos.
    if (name && name !== current.name) {
      await query(
        `UPDATE users SET details = jsonb_set(details::jsonb, '{serviceCategories}',
           (SELECT jsonb_agg(CASE WHEN e = @old THEN to_jsonb(@new::text) ELSE to_jsonb(e) END)
            FROM jsonb_array_elements_text(details::jsonb -> 'serviceCategories') AS e))::text
         WHERE jsonb_typeof(details::jsonb -> 'serviceCategories') = 'array'
           AND details::jsonb -> 'serviceCategories' ? @old`,
        { old: current.name, new: name },
      );
    }
    res.json(row);
  },
);

adminRouter.delete('/professions/:id', validate({ params: idParam }), async (req, res) => {
  const deleted = await one('DELETE FROM professions WHERE id = @id RETURNING id', {
    id: req.valid.params.id,
  });
  if (!deleted) throw notFound('No existe.');
  res.status(204).end();
});
