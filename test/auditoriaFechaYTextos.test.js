import assert from 'node:assert/strict';
import test from 'node:test';
import pool from '../config/db.js';
import { buildAuditReference, getAuditEvent, listAuditEvents } from '../models/auditoriaModel.js';

test('la fecha del evento se entrega en UTC explícito (con Z) para mostrarla en hora local', async (t) => {
  const calls = [];
  t.mock.method(pool, 'query', async (sql) => {
    calls.push(sql);
    return { rows: [] };
  });

  await listAuditEvents({ page: 1, pageSize: 25 });
  await getAuditEvent(3);

  const withDate = calls.filter((sql) => /AS fecha/.test(sql));
  assert.equal(withDate.length, 2);
  for (const sql of withDate) {
    assert.match(sql, /to_char\(a\.fecha, 'YYYY-MM-DD"T"HH24:MI:SS\.MS"Z"'\) AS fecha/);
  }
});

test('los filtros de fecha usan el día completo en hora de Colombia', async (t) => {
  const calls = [];
  t.mock.method(pool, 'query', async (sql, values) => {
    calls.push({ sql, values });
    return { rows: [{ total: 0 }] };
  });

  await listAuditEvents({ fechaDesde: '2026-12-01', fechaHasta: '2026-12-01', page: 1, pageSize: 25 });

  const { sql, values } = calls[0];
  assert.match(sql, /a\.fecha >= \(\(\$3::date\)::timestamp AT TIME ZONE 'America\/Bogota' AT TIME ZONE 'UTC'\)/);
  assert.match(sql, /a\.fecha < \(\(\(\$4::date\) \+ 1\)::timestamp AT TIME ZONE 'America\/Bogota' AT TIME ZONE 'UTC'\)/);
  assert.deepEqual(values.slice(2), ['2026-12-01', '2026-12-01']);
});

test('se pueden ocultar los movimientos automáticos del sistema', async (t) => {
  const calls = [];
  t.mock.method(pool, 'query', async (sql, values) => {
    calls.push({ sql, values });
    return { rows: [{ total: 0 }] };
  });

  await listAuditEvents({ ocultarAutomaticos: true, page: 1, pageSize: 25 });

  assert.match(calls[0].sql, /NOT \(a\.tabla_afectada = ANY\(\$3::text\[\]\)\)/);
  assert.deepEqual(calls[0].values[2], ['costo_insumo_detalle', 'usuario_modulo']);
  assert.match(calls[0].sql, /creado\.accion = 'CREACION'/);
});

test('el resumen cuenta los eventos por tipo de acción', async (t) => {
  t.mock.method(pool, 'query', async (sql) => {
    if (/GROUP BY a\.accion/.test(sql)) {
      return { rows: [{ accion: 'CREACION', total: 4 }, { accion: 'DESACTIVACION', total: 2 }] };
    }
    if (/COUNT\(\*\)::integer AS total/.test(sql)) return { rows: [{ total: 6 }] };
    return { rows: [] };
  });

  const result = await listAuditEvents({ page: 1, pageSize: 25 });
  assert.deepEqual(result.resumen, { CREACION: 4, DESACTIVACION: 2 });
});

test('la referencia del costo trae subcategoría, categoría y valor legibles', () => {
  const ref = buildAuditReference(
    { entidad: 'costo', valoresNuevos: { idsubcategoria: 3, valor: '180000.00', descripcion: 'Jornales' } },
    { subcategorias: { 3: 'Mano de Obra Directa / Jornales' } },
  );
  assert.deepEqual(ref, {
    nombre: 'Jornales',
    categoria: 'Mano de Obra Directa',
    valor: 180000,
    descripcion: 'Jornales',
  });
});

test('la referencia de una asignación de finca trae la persona y la finca', () => {
  const ref = buildAuditReference(
    { entidad: 'usuario_finca', valoresAnteriores: { id_usuario: 5, idfinca: 1 } },
    { usuarios: { 5: 'Ana Pérez' }, fincas: { 1: 'Monterey' } },
  );
  assert.deepEqual(ref, { persona: 'Ana Pérez', finca: 'Monterey' });
});

test('la referencia de una cosecha calcula el valor total', () => {
  const ref = buildAuditReference(
    { entidad: 'cosecha', valoresNuevos: { cantidad_cosechada: 120, precio_unitario: 9500, idunidadmedida: 2 } },
    { unidades: { 2: 'Kilogramos' } },
  );
  assert.deepEqual(ref, { cantidad: 120, unidad: 'Kilogramos', valor: 1140000 });
});
