import { after, before, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { strToU8, zipSync } from 'fflate';
import { api, closePool, registerUser, resetDatabase } from './helpers.js';
import {
  loadGraduates,
  parseGraduates,
  phoneIntl,
  tidyName,
} from '../src/modules/users/import-graduates.js';

before(resetDatabase);
after(closePool);

const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;');

/** Un .xlsx mínimo (celdas en línea) con una hoja por entrada de `sheets`. */
function xlsx(sheets) {
  const files = {
    'xl/workbook.xml': strToU8(
      `<workbook xmlns:r="r"><sheets>${Object.keys(sheets)
        .map((name, i) => `<sheet name="${esc(name)}" sheetId="${i + 1}" r:id="rId${i + 1}"/>`)
        .join('')}</sheets></workbook>`,
    ),
    'xl/_rels/workbook.xml.rels': strToU8(
      `<Relationships>${Object.keys(sheets)
        .map((_, i) => `<Relationship Id="rId${i + 1}" Target="worksheets/sheet${i + 1}.xml"/>`)
        .join('')}</Relationships>`,
    ),
  };
  Object.values(sheets).forEach((rows, i) => {
    const xmlRows = rows
      .map(
        (cells, r) =>
          `<row r="${r + 1}">${cells
            .map((v, c) => {
              const ref = `${String.fromCharCode(65 + c)}${r + 1}`;
              return `<c r="${ref}" t="inlineStr"><is><t>${esc(v)}</t></is></c>`;
            })
            .join('')}</row>`,
      )
      .join('');
    files[`xl/worksheets/sheet${i + 1}.xml`] = strToU8(
      `<worksheet><sheetData>${xmlRows}</sheetData></worksheet>`,
    );
  });
  return Buffer.from(zipSync(files));
}

const HEADER = [
  'N°',
  'CORREO ELECTRONICO',
  'ESTUDIANTE',
  'EDAD',
  'CELULAR',
  'ESPECIALIDAD',
  'ITEM ESPECIFICO DE ESPECIALIDAD',
];
const TITLE = ['DATOS DE ESTUDIANTES EGRESADOS GESTION 2026'];

const WORKBOOK = xlsx({
  'CONSTRUCCION ': [
    TITLE,
    [],
    HEADER,
    [
      '1',
      'Obra.Fina@Correo.bo ',
      'JUAN CARLOS DE LA CRUZ',
      '22',
      '71234567',
      'Construccion civil',
      'Pintura',
    ],
    [
      '2',
      'hidro@correo.bo',
      'Rosa Mamani',
      '27',
      '12345678',
      'Construcción civil',
      'Conexiones hidrosanitarias',
    ],
    ['3', 'no-es-correo', 'Sin Correo', '30', '71234560', 'Construcción civil', 'Hormigón'],
  ],
  GASTRONOMIA: [
    TITLE,
    HEADER,
    ['1', 'joven@correo.bo', 'Ana Suárez', '17', '61234567', 'Gastronomía', 'Repostería'],
    [
      '2',
      'pan@correo.bo',
      'Luis Peña',
      '18',
      '71234568',
      'Gastronomía y Alimentación',
      'Panadería',
    ],
    ['3', 'HIDRO@correo.bo', 'Repetido', '20', '71234569', 'Gastronomía', 'Cocina nacional'],
    [],
  ],
});

const OPTIONS = { institution: 'Escuela Taller de la Chiquitanía', year: '2026' };
const SOURCE = 'Escuela Taller de la Chiquitanía · egresados 2026';

describe('lectura de la lista de egresados', () => {
  test('arma perfiles de oficio y descarta filas inválidas o repetidas', () => {
    const { records, skipped } = parseGraduates(WORKBOOK, OPTIONS);
    assert.deepEqual(
      records.map((r) => r.email),
      ['obra.fina@correo.bo', 'hidro@correo.bo', 'joven@correo.bo', 'pan@correo.bo'],
    );
    assert.deepEqual(
      skipped.map((s) => s.reason),
      ['correo inválido', 'correo repetido en el Excel'],
    );

    const [painter, plumber, minor, baker] = records;
    assert.equal(painter.name, 'Juan Carlos de la Cruz');
    assert.equal(painter.career, 'Construcción civil');
    assert.equal(painter.specialty, 'Pintura');
    assert.equal(painter.phoneIntl, '59171234567');
    assert.deepEqual(painter.serviceCategories, ['Construcciones Civiles', 'Pintura']);
    assert.match(painter.summary, /Escuela Taller de la Chiquitanía, egreso 2026/);

    assert.deepEqual(plumber.serviceCategories, ['Construcciones Civiles', 'Plomería']);
    assert.equal(plumber.phoneIntl, null, 'un celular que no es boliviano no se inventa');

    assert.equal(minor.isProfilePublic, false, 'menor de edad: perfil privado');
    assert.equal(painter.isProfilePublic, true);
    assert.deepEqual(minor.serviceCategories, ['Cocina', 'Repostería']);
    assert.equal(baker.career, 'Gastronomía y alimentación');
    assert.deepEqual(baker.serviceCategories, ['Cocina', 'Panadería']);
  });

  test('normaliza nombres y celulares', () => {
    assert.equal(tidyName('MARIA  DEL CARMEN'), 'Maria del Carmen');
    assert.equal(tidyName('José de Ávila'), 'José de Ávila');
    assert.equal(phoneIntl('7123 4567'), '59171234567');
    assert.equal(phoneIntl('59161234567'), '59161234567');
    assert.equal(phoneIntl('12345678'), null);
    assert.equal(phoneIntl(''), null);
  });
});

describe('cuentas de egresados', () => {
  before(async () => {
    const { records } = parseGraduates(WORKBOOK, OPTIONS);
    const first = await loadGraduates(records, { source: SOURCE });
    assert.deepEqual(first, { created: 4, alreadyExisted: 0, public: 3, private: 1 });
  });

  test('volver a importar no duplica a nadie', async () => {
    const { records } = parseGraduates(WORKBOOK, OPTIONS);
    const again = await loadGraduates(records, { source: SOURCE });
    assert.equal(again.created, 0);
    assert.equal(again.alreadyExisted, 4);
  });

  test('salen en el directorio los mayores de edad, no el menor', async () => {
    const res = await api().get('/api/profiles?role=seeker').expect(200);
    const names = res.body.map((p) => p.name);
    assert.ok(names.includes('Juan Carlos de la Cruz'));
    assert.ok(names.includes('Luis Peña'));
    assert.ok(!names.includes('Ana Suárez'));
    const painter = res.body.find((p) => p.name === 'Juan Carlos de la Cruz');
    assert.deepEqual(painter.serviceCategories, ['Construcciones Civiles', 'Pintura']);
    assert.equal(painter.taxId, undefined);
  });

  test('no se puede entrar con contraseña antes de activar la cuenta', async () => {
    await api()
      .post('/api/auth/login')
      .send({ email: 'obra.fina@correo.bo', password: 'secreto123' })
      .expect(401);
  });

  test('quien se registra con ese correo activa el perfil ya cargado', async () => {
    const res = await api()
      .post('/api/auth/register')
      .send({
        name: 'Juan C. de la Cruz',
        email: 'obra.fina@correo.bo',
        password: 'mi-clave-nueva',
        role: 'seeker',
        city: 'San José de Chiquitos',
      })
      .expect(201);
    assert.equal(res.body.user.name, 'Juan Carlos de la Cruz', 'se conserva lo cargado');
    assert.equal(res.body.user.city, 'San José de Chiquitos', 'el formulario completa');
    assert.equal(res.body.user.specialty, 'Pintura');
    assert.equal(res.body.user.phoneIntl, '59171234567');

    await api()
      .post('/api/auth/login')
      .send({ email: 'obra.fina@correo.bo', password: 'mi-clave-nueva' })
      .expect(200);

    // Ya activada: nadie más puede «registrarse» encima.
    const again = await api()
      .post('/api/auth/register')
      .send({ name: 'Otra', email: 'obra.fina@correo.bo', password: 'otra-clave', role: 'seeker' })
      .expect(409);
    assert.match(again.body.error, /ya está registrado/);
  });

  test('el celular que faltaba se completa al activar', async () => {
    const res = await api()
      .post('/api/auth/register')
      .send({
        name: 'Rosa Mamani',
        email: 'hidro@correo.bo',
        password: 'clave-de-rosa',
        role: 'seeker',
        phoneIntl: '59176543210',
      })
      .expect(201);
    assert.equal(res.body.user.phoneIntl, '59176543210');
  });

  test('pide el tipo de cuenta de profesional para activar el perfil', async () => {
    const res = await api()
      .post('/api/auth/register')
      .send({ name: 'Luis', email: 'pan@correo.bo', password: 'secreto123', role: 'tourist' })
      .expect(409);
    assert.match(res.body.error, /perfil preparado/);
  });

  test('una cuenta normal sigue sin poder registrarse dos veces', async () => {
    const { user } = await registerUser();
    await api()
      .post('/api/auth/register')
      .send({ name: 'X', email: user.email, password: 'secreto123', role: 'seeker' })
      .expect(409);
  });

  test('el panel de gestión marca las cuentas por activar y su origen', async () => {
    const { ensureAdmin } = await import('../src/db/seed/seed.js');
    const admin = { email: 'gestion.egresados@correo.bo', password: 'clave-larga-123' };
    await ensureAdmin({ ...admin, name: 'Equipo' }, { log: () => {} });
    const login = await api().post('/api/auth/login').send(admin).expect(200);
    const res = await api()
      .get('/api/admin/users?q=correo.bo&limit=50')
      .set({ Authorization: `Bearer ${login.body.token}` })
      .expect(200);
    const byEmail = Object.fromEntries(res.body.items.map((p) => [p.email, p]));
    assert.equal(byEmail['pan@correo.bo'].isPendingClaim, true);
    assert.equal(byEmail['pan@correo.bo'].source, SOURCE);
    assert.equal(byEmail['obra.fina@correo.bo'].isPendingClaim, false);
    assert.equal(byEmail['joven@correo.bo'].isProfilePublic, false);
  });
});
