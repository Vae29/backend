import assert from 'node:assert/strict';
import test from 'node:test';
import pool from '../config/db.js';
import {
  getAvailableKardexOutputs,
  postInventoryConsumption,
} from '../controllers/costeoController.js';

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

test('worker cannot read Kardex outputs for an unassigned crop', async (t) => {
  const queries = [];
  t.mock.method(pool, 'query', async (query) => {
    queries.push(query);
    return { rows: [{ allowed: false }] };
  });
  const response = createResponse();

  await getAvailableKardexOutputs(
    { params: { fincaId: '2', cultivoId: '8' }, user: { id: 5, role: 'worker' } },
    response
  );

  assert.equal(response.statusCode, 403);
  assert.equal(queries.length, 1);
  assert.match(response.body.message, /permiso/);
});

test('admin can read Kardex outputs without a worker assignment', async (t) => {
  const queries = [];
  t.mock.method(pool, 'query', async (query) => {
    queries.push(query);
    if (query.includes('AS pertenece')) return { rows: [{ pertenece: true }] };
    return { rows: [{ idKardex: 12, cantidadDisponible: '4.000000' }] };
  });
  const response = createResponse();

  await getAvailableKardexOutputs(
    { params: { fincaId: '2', cultivoId: '8' }, user: { id: 1, role: 'admin' } },
    response
  );

  assert.equal(response.statusCode, 200);
  assert.equal(queries.length, 2);
  assert.equal(response.body.data[0].idKardex, 12);
});

test('Kardex outputs come from every farm output with remaining balance, not from crop destinations', async (t) => {
  const queries = [];
  t.mock.method(pool, 'query', async (query, params) => {
    queries.push({ query, params });
    if (query.includes('AS pertenece')) return { rows: [{ pertenece: true }] };
    return { rows: [] };
  });
  const response = createResponse();

  await getAvailableKardexOutputs(
    { params: { fincaId: '2', cultivoId: '8' }, user: { id: 1, role: 'admin' } },
    response
  );

  assert.equal(response.statusCode, 200);
  const { query, params } = queries[1];
  assert.doesNotMatch(query, /kardex_destino_cultivo/);
  assert.match(query, /FROM inventario\.kardex k/);
  assert.match(query, /k\.tipo = 'SALIDA'/);
  assert.match(query, /k\.id_finca = \$1/);
  assert.match(query, /- COALESCE\(usado\.cantidad_asociada, 0\) > 0/);
  assert.deepEqual(params, [2]);
});

test('assigned worker can register inventory consumption for the crop', async (t) => {
  const queries = [];
  t.mock.method(pool, 'query', async (query) => {
    queries.push(query);
    if (query.includes('usuario_cultivo')) return { rows: [{ allowed: true }] };
    if (query.includes('AS pertenece')) return { rows: [{ pertenece: true }] };
    return { rows: [{ costoId: 31 }] };
  });
  const response = createResponse();

  await postInventoryConsumption(
    {
      user: { id: 5, role: 'worker' },
      body: {
        fincaId: 2,
        cultivoId: 8,
        estadoPagoId: 1,
        subcategoriaId: 4,
        detalles: [{ idKardex: 12, cantidad: 2.5 }],
      },
    },
    response
  );

  assert.equal(response.statusCode, 201);
  assert.deepEqual(response.body.data, { costoId: 31 });
  assert.equal(queries.length, 3);
  assert.match(queries[2], /fn_registrar_costo_materia_prima_detallado/);
});

test('worker cannot register inventory consumption for an unassigned crop', async (t) => {
  const queries = [];
  t.mock.method(pool, 'query', async (query) => {
    queries.push(query);
    return { rows: [{ allowed: false }] };
  });
  const response = createResponse();

  await postInventoryConsumption(
    {
      user: { id: 5, role: 'worker' },
      body: {
        fincaId: 2,
        cultivoId: 8,
        estadoPagoId: 1,
        subcategoriaId: 4,
        detalles: [{ idKardex: 12, cantidad: 2.5 }],
      },
    },
    response
  );

  assert.equal(response.statusCode, 403);
  assert.equal(queries.length, 1);
  assert.match(response.body.message, /permiso/);
});

test('outputs are not listed when the crop belongs to another farm, even for an admin', async (t) => {
  const queries = [];
  t.mock.method(pool, 'query', async (query, params) => {
    queries.push({ query, params });
    if (query.includes('AS pertenece')) return { rows: [{ pertenece: false }] };
    return { rows: [{ idKardex: 99 }] };
  });
  const response = createResponse();

  await getAvailableKardexOutputs(
    { params: { fincaId: '7', cultivoId: '8' }, user: { id: 1, role: 'admin' } },
    response
  );

  assert.equal(response.statusCode, 409);
  assert.match(response.body.message, /no pertenece a la finca seleccionada/);
  assert.deepEqual(queries[0].params, [7, 8]);
  assert.equal(queries.some(({ query }) => /FROM inventario\.kardex k/.test(query)), false);
});

test('consumption is rejected when the crop belongs to another farm, even for an admin', async (t) => {
  const queries = [];
  t.mock.method(pool, 'query', async (query) => {
    queries.push(query);
    if (query.includes('AS pertenece')) return { rows: [{ pertenece: false }] };
    return { rows: [{ costoId: 31 }] };
  });
  const response = createResponse();

  await postInventoryConsumption(
    {
      user: { id: 1, role: 'admin' },
      body: {
        fincaId: 7,
        cultivoId: 8,
        estadoPagoId: 1,
        subcategoriaId: 4,
        detalles: [{ idKardex: 12, cantidad: 2.5 }],
      },
    },
    response
  );

  assert.equal(response.statusCode, 409);
  assert.equal(queries.some((query) => /fn_registrar_costo_materia_prima_detallado/.test(query)), false);
});
