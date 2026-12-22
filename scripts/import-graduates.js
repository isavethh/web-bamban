// Carga una lista de egresados como perfiles de profesional/técnico por activar.
//
//   npm run graduates:import -- --file "data/DATOS DE ESTUDIANTES EGRESADOS 2026.xlsx"
//   npm run graduates:import -- --file ... --dry-run   (solo muestra el resumen)
//
// Solo imprime conteos: el Excel tiene datos personales (correos, celulares).
import { readFile } from 'node:fs/promises';
import { parseArgs } from 'node:util';

const { values } = parseArgs({
  options: {
    file: { type: 'string' },
    institution: { type: 'string', default: 'Escuela Taller de la Chiquitanía' },
    year: { type: 'string', default: '2026' },
    'dry-run': { type: 'boolean', default: false },
  },
});

try {
  if (!values.file) throw new Error('Indica el Excel con --file "ruta/al/archivo.xlsx".');
  const { parseGraduates } = await import('../src/modules/users/import-graduates.js');
  const { records, skipped } = parseGraduates(await readFile(values.file), values);
  const byCareer = {};
  for (const r of records) byCareer[r.career] = (byCareer[r.career] ?? 0) + 1;
  console.log(
    JSON.stringify({
      rows: records.length,
      minors: records.filter((r) => !r.isProfilePublic).length,
      withoutPhone: records.filter((r) => !r.phoneIntl).length,
      byCareer,
      skipped,
    }),
  );
  if (!values['dry-run']) {
    const { loadGraduates } = await import('../src/modules/users/import-graduates.js');
    const { closePool } = await import('../src/db/pool.js');
    try {
      const source = `${values.institution} · egresados ${values.year}`;
      console.log('Base de datos:', JSON.stringify(await loadGraduates(records, { source })));
    } finally {
      await closePool();
    }
  }
} catch (err) {
  console.error(err.message ?? err);
  process.exitCode = 1;
}
