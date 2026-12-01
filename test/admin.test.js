import { after, before, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { api, closePool, demoLogin, registerUser, resetDatabase } from './helpers.js';

const { ensureAdmin } = await import('../src/db/seed/seed.js');
const { query } = await import('../src/db/pool.js');

const ADMIN = {
  email: 'equipo.coordinacion@correo.bo',
  password: 'clave-larga-123',
  name: 'Equipo',
};

let admin;

async function adminLogin() {
  const res = await api()
    .post('/api/auth/login')
    .send({ email: ADMIN.email, password: ADMIN.password })
    .expect(200);
  return { ...res.body, auth: { Authorization: `Bearer ${res.body.token}` } };
}

before(async () => {
  await resetDatabase();
  await query('DELETE FROM users WHERE email = @email', { email: ADMIN.email });
  await ensureAdmin(ADMIN, { log: () => {} });
  admin = await adminLogin();
});
after(closePool);

describe('cuenta de gestión', () => {
  test('ingresa con rol admin y no aparece en el directorio público', async () => {
    assert.equal(admin.user.role, 'admin');
    assert.equal(admin.user.isProfilePublic, false);
    const list = await api().get('/api/profiles').expect(200);
    assert.ok(!list.body.some((p) => p.id === admin.user.id));
    await api().get(`/api/profiles/${admin.user.id}`).expect(404);
  });

  test('no se puede registrar ni entrar como demo con rol admin', async () => {
    await api()
      .post('/api/auth/register')
      .send({ name: 'X', email: 'x-admin@correo.bo', password: 'secreto123', role: 'admin' })
      .expect(400);
    await api().post('/api/auth/demo').send({ role: 'admin' }).expect(400);
  });

  test('ensureAdmin repone la contraseña si alguien registró antes ese correo', async () => {
    const email = 'tomado@correo.bo';
    await registerUser({ email, password: 'otra-clave' });
    await ensureAdmin({ email, password: 'nueva-clave-123', name: 'Equipo' }, { log: () => {} });
    await api().post('/api/auth/login').send({ email, password: 'otra-clave' }).expect(401);
    const ok = await api()
      .post('/api/auth/login')
      .send({ email, password: 'nueva-clave-123' })
      .expect(200);
    assert.equal(ok.body.user.role, 'admin');
    await query('DELETE FROM users WHERE email = @email', { email });
  });

  test('las rutas de gestión exigen la cuenta de gestión', async () => {
    await api().get('/api/admin/overview').expect(401);
    const pro = await demoLogin('seeker');
    await api().get('/api/admin/overview').set(pro.auth).expect(403);
    await api().get('/api/admin/users').set(pro.auth).expect(403);
  });
});

describe('panel de gestión', () => {
  test('resumen con personas por rol y empresas por rubro', async () => {
    const res = await api().get('/api/admin/overview').set(admin.auth).expect(200);
    assert.ok(res.body.users.total > 0);
    assert.equal(typeof res.body.users.byRole.seeker, 'number');
    assert.equal(res.body.users.byRole.admin, undefined);
    assert.equal(res.body.users.signupsByDay.length, 14);
    assert.ok(res.body.businesses.bySector.some((s) => s.id === 'hospedaje'));
    assert.ok(res.body.content.trades > 0);
  });

  test('lista a todas las personas, también las privadas, y busca', async () => {
    const hidden = await registerUser({
      name: 'Rosa Privada Ticona',
      isProfilePublic: false,
      serviceCategories: ['Cosmetología'],
    });
    const all = await api().get('/api/admin/users?limit=200').set(admin.auth).expect(200);
    assert.ok(all.body.items.some((u) => u.id === hidden.user.id));
    assert.ok(!all.body.items.some((u) => u.role === 'admin'));

    const found = await api().get('/api/admin/users?q=cosmetologia').set(admin.auth).expect(200);
    assert.deepEqual(
      found.body.items.map((u) => u.id),
      [hidden.user.id],
    );

    const detail = await api()
      .get(`/api/admin/users/${hidden.user.id}`)
      .set(admin.auth)
      .expect(200);
    assert.equal(detail.body.profile.name, 'Rosa Privada Ticona');
    assert.equal(detail.body.activity.logins, 1);
  });

  test('los más activos quedan primero', async () => {
    const busy = await registerUser({ name: 'Activa' });
    for (let i = 0; i < 3; i++) {
      await api()
        .post('/api/posts')
        .set(busy.auth)
        .send({ kind: 'news', body: `Publicación ${i}` })
        .expect(201);
    }
    const res = await api().get('/api/admin/users?sort=active&limit=5').set(admin.auth).expect(200);
    const scores = res.body.items.map((u) => u.activity.score);
    assert.deepEqual(
      scores,
      [...scores].sort((a, b) => b - a),
    );
    const me = await api().get(`/api/admin/users/${busy.user.id}`).set(admin.auth).expect(200);
    assert.equal(me.body.activity.posts, 3);
  });

  test('empresas por rubro y verificación', async () => {
    const hotel = await registerUser({
      role: 'employer',
      name: 'Hotel Prueba',
      businessSector: 'hospedaje',
      businessType: 'hostal',
    });
    const res = await api()
      .get('/api/admin/businesses?sector=hospedaje')
      .set(admin.auth)
      .expect(200);
    assert.ok(res.body.items.every((b) => b.businessSector === 'hospedaje'));
    const item = res.body.items.find((b) => b.id === hotel.user.id);
    assert.equal(item.typeLabel, 'Hostal o residencial');
    const sector = res.body.sectors.find((s) => s.id === 'hospedaje');
    assert.ok(sector.types.find((t) => t.id === 'hostal').count >= 1);

    const v = await api()
      .patch(`/api/admin/users/${hotel.user.id}`)
      .set(admin.auth)
      .send({ isEmployerVerified: true })
      .expect(200);
    assert.equal(v.body.isEmployerVerified, true);
  });
});

describe('profesiones y oficios', () => {
  test('el catálogo público trae las de belleza', async () => {
    const res = await api().get('/api/professions').expect(200);
    const names = res.body.map((p) => p.name);
    assert.ok(names.includes('Cosmetología'));
    assert.ok(names.includes('Peluquería'));
    assert.ok(names.includes('Medicina'));
  });

  test('agregar, renombrar (también en los perfiles) y borrar', async () => {
    const created = await api()
      .post('/api/admin/professions')
      .set(admin.auth)
      .send({ name: 'Tatuajes', kind: 'oficio' })
      .expect(201);
    await api()
      .post('/api/admin/professions')
      .set(admin.auth)
      .send({ name: 'tatuajes', kind: 'oficio' })
      .expect(409);

    const pro = await registerUser({ serviceCategories: ['Tatuajes', 'Pintura'] });
    const list = await api().get('/api/admin/professions').set(admin.auth).expect(200);
    assert.equal(list.body.find((p) => p.name === 'Tatuajes').profiles, 1);

    await api()
      .patch(`/api/admin/professions/${created.body.id}`)
      .set(admin.auth)
      .send({ name: 'Tatuaje y piercing' })
      .expect(200);
    const me = await api().get('/api/me').set(pro.auth).expect(200);
    assert.deepEqual(me.body.serviceCategories, ['Tatuaje y piercing', 'Pintura']);

    await api().delete(`/api/admin/professions/${created.body.id}`).set(admin.auth).expect(204);
    const after = await api().get('/api/professions').expect(200);
    assert.ok(!after.body.some((p) => p.id === created.body.id));
  });

  test('un profesional no puede agregar profesiones', async () => {
    const pro = await demoLogin('seeker');
    await api()
      .post('/api/admin/professions')
      .set(pro.auth)
      .send({ name: 'Algo', kind: 'oficio' })
      .expect(403);
  });
});
