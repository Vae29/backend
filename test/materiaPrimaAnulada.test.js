import assert from 'node:assert/strict'
import test from 'node:test'
import pool from '../config/db.js'
import { changeCostoState } from '../models/asinaciones-usuarioModel.js'
import { getAvailableKardexOutputs } from '../models/costeoModel.js'

test('el saldo de las salidas solo descuenta consumos de costos activos', async (t) => {
  const queries = []
  t.mock.method(pool, 'query', async (query) => {
    queries.push(query)
    return { rows: [] }
  })

  await getAvailableKardexOutputs(1)
  assert.match(queries[0], /JOIN public\.costo co ON co\.idcosto = d\.idcosto AND co\.estado_registro = 1/)
})

test('reanudar un costo sin saldo en la salida devuelve 409 con el mensaje de la BD', async (t) => {
  const message = 'No se puede reanudar el costo: de la salida de inventario de "Abono" (#9) solo quedan 4 kg disponibles y este costo necesita 7 kg.'
  t.mock.method(pool, 'query', async (query) => {
    if (query.includes('UPDATE costo')) {
      throw Object.assign(new Error(message), { code: '23514' })
    }
    // Validaciones previas (assertManualMateriaPrimaNotUsed): sin bloqueo.
    return { rows: [{ applied: false, available: false, exists: false }] }
  })

  await assert.rejects(changeCostoState(5, 'ACTIVO'), (error) => {
    assert.equal(error.statusCode, 409)
    assert.equal(error.message, message)
    return true
  })
})

test('otros errores de la BD al cambiar el estado no se convierten en 409', async (t) => {
  t.mock.method(pool, 'query', async (query) => {
    if (query.includes('UPDATE costo')) {
      throw Object.assign(new Error('conexión perdida'), { code: '08006' })
    }
    return { rows: [{ applied: false }] }
  })

  await assert.rejects(changeCostoState(5, 'ANULADO'), (error) => {
    assert.equal(error.statusCode, undefined)
    return true
  })
})
