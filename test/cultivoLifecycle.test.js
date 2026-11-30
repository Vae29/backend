import assert from 'node:assert/strict';
import test from 'node:test';
import pool from '../config/db.js';
import {
  postCosecha,
  postCosto,
  postEtapaPorCultivo,
  putCultivo,
  putEtapaPorCultivo,
} from '../controllers/asignaciones-usuarioController.js';

function createResponse() {
  return {
    statusCode: 200,
    body: null,
    status(code) {
      this.statusCode = code;
      return this;
    },
    json(body) {
      this.body = body;
      return this;
    },
  };
}

// Simula la base: el cultivo 5 tiene el estado indicado y los ids de estado son fijos.
function mockDatabase(t, { estadoCultivo = 'En Proceso', activo = true, estadoEtapaNueva = 'En Proceso' } = {}) {
  const queries = [];
  const estados = { 1: 'En Proceso', 2: 'Finalizado', 3: 'En Pausa' };
  t.mock.method(pool, 'query', async (sql, values = []) => {
    queries.push({ sql, values });
    if (/FROM cultivo c\s+JOIN estado_cultivo estado ON estado\.idestadocultivo = c\.idestadocultivo\s+WHERE c\.idcultivo = \$1$/m.test(sql.trim())
      || /AS en_proceso/.test(sql)) {
      return {
        rows: [{
          id: 5,
          activo,
          estado: estadoCultivo,
          en_proceso: estadoCultivo.trim().toLowerCase() === 'en proceso',
        }],
      };
    }
    if (/SELECT idcultivo FROM etapa_cultivo WHERE idetapacultivo/.test(sql)) return { rows: [{ idcultivo: 5 }] };
    if (/SELECT nombre FROM estado_cultivo WHERE idestadocultivo/.test(sql)) {
      return { rows: [{ nombre: estados[values[0]] ?? estadoEtapaNueva }] };
    }
    if (/SELECT idestadocultivo\s+FROM estado_cultivo\s+WHERE lower/.test(sql)) {
      const name = String(values[0]).toLowerCase();
      const id = Object.entries(estados).find(([, n]) => n.toLowerCase() === name)?.[0];
      return { rows: [{ idestadocultivo: Number(id) }] };
    }
    if (/UPDATE cultivo/.test(sql)) return { rows: [{ id: 5, nombre: 'Mango', idestado: values[2] }] };
    if (/UPDATE etapa_cultivo/.test(sql) && /COALESCE\(fecha_final, CURRENT_DATE\)/.test(sql)) {
      return { rows: [{ id: 11 }, { id: 12 }] };
    }
    return { rows: [] };
  });
  return queries;
}

const costBody = {
  valor: '1000',
  idcultivo: 5,
  idetapa_cultivo: 11,
  idsubcategoria: 3,
  idfinca: 1,
  idestado_pago: 1,
};

for (const estado of ['Finalizado', 'En Pausa', 'Suspendido', 'Perdido']) {
  test(`a crop in state "${estado}" rejects new costs, harvests and stages`, async (t) => {
    const queries = mockDatabase(t, { estadoCultivo: estado });
    t.mock.method(console, 'error', () => {});

    const cost = createResponse();
    await postCosto({ body: costBody, user: { id: 1 } }, cost);
    const harvest = createResponse();
    await postCosecha({ params: { cultivoId: '5' }, body: { cantidad: '10', idunidadmedida: 1, precio: '100', idtipo_precio: 1 } }, harvest);
    const stage = createResponse();
    await postEtapaPorCultivo({ params: { cultivoId: '5' }, body: { idetapa: 2 } }, stage);

    for (const response of [cost, harvest, stage]) {
      assert.equal(response.statusCode, 409);
      assert.match(response.body.message, new RegExp(`cultivo está "${estado}"`));
    }
    assert.equal(queries.some(({ sql }) => /INSERT INTO (costo|cosecha|etapa_cultivo)/.test(sql)), false);
  });
}

test('an archived crop rejects new costs even if its state is En Proceso', async (t) => {
  mockDatabase(t, { estadoCultivo: 'En Proceso', activo: false });
  const response = createResponse();
  await postCosto({ body: costBody, user: { id: 1 } }, response);
  assert.equal(response.statusCode, 409);
  assert.match(response.body.message, /archivado/);
});

test('a crop En Proceso still requires a stage En Proceso to register a cost', async (t) => {
  mockDatabase(t, { estadoCultivo: 'En Proceso' });
  const response = createResponse();
  await postCosto({ body: { ...costBody, idetapa_cultivo: null }, user: { id: 1 } }, response);
  assert.equal(response.statusCode, 400);
  assert.match(response.body.message, /no tiene una etapa En proceso/);
});

test('moving a crop out of En Proceso finalizes all of its stages', async (t) => {
  const queries = mockDatabase(t, { estadoCultivo: 'En Proceso' });
  const response = createResponse();
  await putCultivo({ params: { id: '5' }, body: { nombre: 'Mango', idtipocultivo: 1, idestado: 3 } }, response);

  assert.equal(response.statusCode, 200);
  assert.equal(response.body.data.etapasFinalizadas, 2);
  const finalize = queries.find(({ sql }) => /UPDATE etapa_cultivo/.test(sql));
  assert.match(finalize.sql, /idestadocultivo IS DISTINCT FROM \$1/);
  assert.deepEqual(finalize.values, [2, 5]);
});

test('keeping a crop En Proceso does not touch its stages', async (t) => {
  const queries = mockDatabase(t, { estadoCultivo: 'En Proceso' });
  const response = createResponse();
  await putCultivo({ params: { id: '5' }, body: { nombre: 'Mango', idtipocultivo: 1, idestado: 1 } }, response);

  assert.equal(response.statusCode, 200);
  assert.equal(response.body.data.etapasFinalizadas, 0);
  assert.equal(queries.some(({ sql }) => /UPDATE etapa_cultivo/.test(sql)), false);
});

test('a stage of a closed crop cannot be reopened', async (t) => {
  const queries = mockDatabase(t, { estadoCultivo: 'Finalizado' });
  const response = createResponse();
  await putEtapaPorCultivo({ params: { id: '11' }, body: { idestado: 1 } }, response);

  assert.equal(response.statusCode, 409);
  assert.match(response.body.message, /permanecen finalizadas/);
  assert.equal(queries.some(({ sql }) => /UPDATE etapa_cultivo/.test(sql)), false);
});
