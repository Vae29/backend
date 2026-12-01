import assert from 'node:assert/strict'
import test from 'node:test'
import { buildReportQuery } from '../models/reportModel.js'

// Los costos y cosechas anulados no deben sumar como gasto ni como ingreso en ningún reporte.
const COST_REPORTS = ['costos', 'por-cultivo', 'rentabilidad', 'trabajador']
const HARVEST_REPORTS = ['produccion', 'por-cultivo', 'rentabilidad']

for (const type of COST_REPORTS) {
  test(`el reporte "${type}" solo suma costos activos`, () => {
    const { query } = buildReportQuery(type, { fincaId: 1 })
    assert.match(query, /co\.estado_registro = 1/)
    // Cada lectura de la tabla costo va acompañada del filtro de activos.
    const reads = (query.match(/FROM costo co/g) || []).length
    const filters = (query.match(/co\.estado_registro = 1/g) || []).length
    assert.ok(filters >= reads, `${type}: ${reads} lecturas de costo y ${filters} filtros`)
  })
}

for (const type of HARVEST_REPORTS) {
  test(`el reporte "${type}" solo suma cosechas activas`, () => {
    const { query } = buildReportQuery(type, { fincaId: 1 })
    const reads = (query.match(/FROM cosecha cc/g) || []).length
    const filters = (query.match(/cc\.estado_registro = 1/g) || []).length
    assert.ok(reads > 0)
    assert.ok(filters >= reads, `${type}: ${reads} lecturas de cosecha y ${filters} filtros`)
  })
}
