import assert from 'node:assert/strict';
import test from 'node:test';
import pool from '../config/db.js';
import {
  NOT_ASSIGNED_MESSAGE,
  NOT_OWNER_MESSAGE,
  changeCosechaStateController,
  changeCostoStateController,
  changeEtapaStateController,
  postCosecha,
  putCosto,
} from '../controllers/asignaciones-usuarioController.js';
import { fetchRecordOwner } from '../models/asinaciones-usuarioModel.js';

function createResponse() {
  return {
    statusCode: 200,
    body: null,
    status(code) { this.statusCode = code; return this; },
    json(body) { this.body = body; return this; },
  };
}

// Simula la base: columnas existentes, dueño de cada registro y el UPDATE de estado.
function mockDatabase(t, { owners = {}, assigned = [], hasOwnerColumn = true } = {}) {
  const updates = [];
  t.mock.method(pool, 'query', async (sql, params = []) => {
    if (/information_schema\.columns/.test(sql)) {
      return { rows: [{ available: params[1] === 'creado_por' ? hasOwnerColumn : true }] };
    }
    const ownerMatch = sql.match(/FROM public\.(costo|cosecha|etapa_cultivo) t\s+WHERE t\.\w+ = \$1/);
    if (ownerMatch) {
      const key = `${ownerMatch[1]}:${params[0]}`;
      if (!(key in owners)) return { rows: [] };
      return { rows: [{ idcultivo: 7, owner_id: owners[key] }] };
    }
    if (/FROM usuario_cultivo/.test(sql)) {
      return { rows: assigned.includes(Number(params[1])) ? [{ '?column?': 1 }] : [] };
    }
    if (/^\s*UPDATE (costo|cosecha|etapa_cultivo)\s/.test(sql)) {
      updates.push({ sql, params });
      return { rows: [{ id: params[1], estado_registro: 'ANULADO' }] };
    }
    return { rows: [] };
  });
  return updates;
}

const worker = { id: 5, role: 'worker' };
const admin = { id: 1, role: 'admin' };
const anular = (user, id) => ({ user, params: { id: String(id) }, body: { nuevoEstado: 'ANULADO', motivo: 'error de digitación' } });

test('un trabajador puede anular la cosecha que él registró', async (t) => {
  const updates = mockDatabase(t, { owners: { 'cosecha:10': 5 } });
  const res = createResponse();
  await changeCosechaStateController(anular(worker, 10), res);
  assert.equal(res.statusCode, 200);
  assert.equal(updates.length, 1);
});

test('un trabajador NO puede anular registros de otro trabajador ni del administrador', async (t) => {
  const updates = mockDatabase(t, { owners: { 'cosecha:11': 8, 'etapa_cultivo:12': 1, 'costo:13': 1 } });

  for (const [controller, id] of [
    [changeCosechaStateController, 11],
    [changeEtapaStateController, 12],
    [changeCostoStateController, 13],
  ]) {
    const res = createResponse();
    await controller(anular(worker, id), res);
    assert.equal(res.statusCode, 403);
    assert.equal(res.body.message, NOT_OWNER_MESSAGE);
  }
  assert.equal(updates.length, 0, 'no se debe tocar la base');
});

test('registros sin autor conocido solo los modifica el administrador', async (t) => {
  mockDatabase(t, { owners: { 'cosecha:14': null } });
  const res = createResponse();
  await changeCosechaStateController(anular(worker, 14), res);
  assert.equal(res.statusCode, 403);
});

test('el administrador anula cualquier registro', async (t) => {
  const updates = mockDatabase(t, { owners: { 'cosecha:11': 8 } });
  const res = createResponse();
  await changeCosechaStateController(anular(admin, 11), res);
  assert.equal(res.statusCode, 200);
  assert.equal(updates.length, 1);
});

test('un trabajador tampoco puede editar costos ajenos', async (t) => {
  mockDatabase(t, { owners: { 'costo:20': 1 } });
  const res = createResponse();
  await putCosto({
    user: worker,
    params: { id: '20' },
    body: { valor: '1000', idsubcategoria: 3, idestado_pago: 1, descripcion: 'x' },
  }, res);
  assert.equal(res.statusCode, 403);
  assert.equal(res.body.message, NOT_OWNER_MESSAGE);
});

test('registro inexistente responde 404 al trabajador', async (t) => {
  mockDatabase(t, { owners: {} });
  const res = createResponse();
  await changeEtapaStateController(anular(worker, 99), res);
  assert.equal(res.statusCode, 404);
});

test('un trabajador solo registra cosechas en cultivos asignados', async (t) => {
  mockDatabase(t, { assigned: [7] });
  const res = createResponse();
  await postCosecha({
    user: worker,
    params: { cultivoId: '8' },
    body: { cantidad: '10', idunidadmedida: 1, precio: '1000', idtipo_precio: 1 },
  }, res);
  assert.equal(res.statusCode, 403);
  assert.equal(res.body.message, NOT_ASSIGNED_MESSAGE);
});

test('sin la columna creado_por el autor se toma de la auditoría', async (t) => {
  let ownerSql = '';
  t.mock.method(pool, 'query', async (sql, params = []) => {
    if (/information_schema\.columns/.test(sql)) return { rows: [{ available: false }] };
    ownerSql = sql;
    assert.deepEqual(params, [10, 'cosecha']);
    return { rows: [{ idcultivo: 7, owner_id: 5 }] };
  });
  const owner = await fetchRecordOwner('cosecha', 10);
  assert.deepEqual(owner, { idcultivo: 7, ownerId: 5 });
  assert.match(ownerSql, /NULL::integer/);
  assert.match(ownerSql, /a\.accion = 'CREACION'/);
});
